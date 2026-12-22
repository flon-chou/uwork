package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.plan.dao.PlanRepository;
import com.uwork.server.commerce.pricing.dao.ExchangeRatioRepository;
import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.model.ExchangeRatioDO;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * 平台积分兑换比例管理（US-PLT-20 / §5.4.1）：版本化写入、立即生效；
 * 变更即平台级重估——同一事务内批量重发全部已有平台价版本的模型并重算 credits_source='derived'
 * 的非体验套餐（manual 手工优惠套餐保持不变），任一步失败整体回滚；写审计。
 */
@Service
public class ExchangeRatioAdminService {

    /** 待生效平台价版本存在时跳过重估的跳过原因（响应 skipped[].reason 固定值）。 */
    public static final String SKIP_PENDING_FUTURE_VERSION = "pending_future_version";

    private static final BigDecimal MAX_RATIO_EXCLUSIVE = new BigDecimal("10000000000");
    private static final int RATIO_SCALE = 8;

    private final ExchangeRatioRepository ratios;
    private final PriceModelRepository priceModels;
    private final ModelPriceAdminService modelPriceAdmin;
    private final PlanRepository plans;
    private final AuditPort audit;
    private final ClockHolder clock;

    public ExchangeRatioAdminService(
            ExchangeRatioRepository ratios,
            PriceModelRepository priceModels,
            ModelPriceAdminService modelPriceAdmin,
            PlanRepository plans,
            AuditPort audit,
            ClockHolder clock) {
        this.ratios = ratios;
        this.priceModels = priceModels;
        this.modelPriceAdmin = modelPriceAdmin;
        this.plans = plans;
        this.audit = audit;
        this.clock = clock;
    }

    /** 当前比例视图：未设置时 ratio=null、version=0；affected 按当前库存计算供确认弹窗展示。 */
    public Map<String, Object> view() {
        ExchangeRatioDO latest = ratios.findLatest().orElse(null);
        Instant now = clock.now();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("ratio", latest == null ? null : latest.ratio());
        view.put("version", latest == null ? 0 : latest.version());
        view.put("updated_by", latest == null ? null : latest.updatedBy());
        view.put("updated_at", latest == null ? null : latest.createdAt());
        view.put("affected", affected(now));
        return view;
    }

    @Transactional
    public Map<String, Object> update(JsonNode body, String operatorId) {
        BigDecimal ratio = parseRatio(body);
        Instant now = clock.now();
        ExchangeRatioDO before = ratios.findLatest().orElse(null);
        int nextVersion = (before == null ? 0 : before.version()) + 1;
        ratios.insert(nextVersion, ratio, operatorId);

        List<String> republished = new ArrayList<>();
        List<Map<String, Object>> skipped = new ArrayList<>();
        for (String modelId : priceModels.listModelIdsWithPlatformPrice()) {
            if (priceModels.findNextUpcomingModelPrice(modelId, now).isPresent()) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("model_id", modelId);
                item.put("reason", SKIP_PENDING_FUTURE_VERSION);
                skipped.add(item);
                continue;
            }
            ModelPriceVersionDO existing = priceModels.findLatestModelPrice(modelId)
                    .orElseThrow(() -> new IllegalStateException("平台价版本缺失：" + modelId));
            BigDecimal minCharge = existing.minChargeCredits() == null
                    ? BigDecimal.ZERO : existing.minChargeCredits();
            Instant effectiveFrom = now;
            Optional<Instant> maxEffectiveFrom = priceModels.findMaxModelPriceEffectiveFrom(modelId);
            if (maxEffectiveFrom.isPresent() && !effectiveFrom.isAfter(maxEffectiveFrom.get())) {
                effectiveFrom = maxEffectiveFrom.get().plusMillis(1);
            }
            modelPriceAdmin.publishWithRatio(
                    modelId, existing.coefficient(), ratio, minCharge, effectiveFrom);
            republished.add(modelId);
        }

        int plansRederived = plans.rederiveDerivedPlans(ratio);
        int plansManualKept = plans.countNonTrialPlansByCreditsSource("manual");

        ExchangeRatioDO stored = ratios.findLatest()
                .orElseThrow(() -> new IllegalStateException("兑换比例版本写入后未回读"));
        Map<String, Object> auditBefore = new LinkedHashMap<>();
        auditBefore.put("ratio", before == null ? null : before.ratio());
        auditBefore.put("version", before == null ? 0 : before.version());
        Map<String, Object> auditAfter = new LinkedHashMap<>();
        auditAfter.put("ratio", stored.ratio());
        auditAfter.put("version", stored.version());
        auditAfter.put("models_republished", List.copyOf(republished));
        auditAfter.put("models_skipped", List.copyOf(skipped));
        auditAfter.put("plans_rederived", plansRederived);
        auditAfter.put("plans_manual_kept", plansManualKept);
        audit.write("admin.exchange-ratio.updated", "exchange_ratio", String.valueOf(stored.version()),
                auditBefore, auditAfter);

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("ratio", stored.ratio());
        response.put("version", stored.version());
        response.put("updated_by", stored.updatedBy());
        response.put("updated_at", stored.createdAt());
        response.put("models_republished", List.copyOf(republished));
        response.put("models_skipped", List.copyOf(skipped));
        response.put("plans_rederived", plansRederived);
        response.put("plans_manual_kept", plansManualKept);
        return response;
    }

    private Map<String, Object> affected(Instant now) {
        int toRepublish = 0;
        int pendingFuture = 0;
        for (String modelId : priceModels.listModelIdsWithPlatformPrice()) {
            if (priceModels.findNextUpcomingModelPrice(modelId, now).isPresent()) {
                pendingFuture++;
            } else {
                toRepublish++;
            }
        }
        Map<String, Object> affected = new LinkedHashMap<>();
        affected.put("models_to_republish", toRepublish);
        affected.put("models_pending_future", pendingFuture);
        affected.put("derived_plans", plans.countNonTrialPlansByCreditsSource("derived"));
        affected.put("manual_plans", plans.countNonTrialPlansByCreditsSource("manual"));
        return affected;
    }

    private static BigDecimal parseRatio(JsonNode body) {
        if (body == null || !body.isObject()) {
            throw new IllegalArgumentException("请求体必须是 JSON 对象");
        }
        JsonNode value = body.path("ratio");
        if (!value.isNumber()) {
            throw new IllegalArgumentException("ratio 必填且为正数");
        }
        BigDecimal ratio = value.decimalValue();
        if (ratio.signum() <= 0) {
            throw new IllegalArgumentException("ratio 必填且为正数");
        }
        if (ratio.compareTo(MAX_RATIO_EXCLUSIVE) >= 0) {
            throw new IllegalArgumentException("ratio 超出 DECIMAL(18,8) 精度（整数部分最多 10 位）");
        }
        BigDecimal stripped = ratio.stripTrailingZeros();
        if (stripped.scale() > RATIO_SCALE) {
            throw new IllegalArgumentException("ratio 超出 DECIMAL(18,8) 精度（最多 8 位小数）");
        }
        return stripped.setScale(RATIO_SCALE, RoundingMode.UNNECESSARY);
    }
}
