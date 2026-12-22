package com.uwork.server.commerce.plan.service;

import com.uwork.server.commerce.plan.dao.PlanRepository;
import com.uwork.server.commerce.pricing.dao.ExchangeRatioRepository;
import com.uwork.server.commerce.pricing.model.ExchangeRatioDO;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.plan.model.PlanDO;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.Timestamp;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/** 套餐当前商品配置管理：code 自动生成，编辑按 config_version 乐观锁。 */
@Service
public class PlanAdminService {

    private static final Set<String> AUDIENCES = Set.of("personal", "organization", "trial");
    private static final Set<String> STATUSES = Set.of("active", "disabled");
    private static final Set<String> CYCLES = Set.of("one_time", "monthly", "yearly");
    private static final Set<String> CREATE_FIELDS = Set.of(
            "name", "audience", "status", "price", "currency", "billing_cycle",
            "credits_included", "bonus_credits", "validity_days", "seat_count");
    private static final Set<String> UPDATE_FIELDS = Set.of(
            "expected_config_version", "name", "audience", "status", "price", "currency",
            "billing_cycle", "credits_included", "bonus_credits", "validity_days", "seat_count");

    private static final int CREDITS_SCALE = 4;

    private final PlanRepository plans;
    private final ExchangeRatioRepository exchangeRatios;
    private final AuditPort audit;
    private final TransactionTemplate tx;

    public PlanAdminService(PlanRepository plans, ExchangeRatioRepository exchangeRatios,
            AuditPort audit, TransactionTemplate tx) {
        this.plans = plans;
        this.exchangeRatios = exchangeRatios;
        this.audit = audit;
        this.tx = tx;
    }

    public Map<String, Object> create(JsonNode body) {
        rejectUnknownFields(body, CREATE_FIELDS);
        String name = requireText(body, "name");
        String audience = requireText(body, "audience");
        if (!AUDIENCES.contains(audience)) {
            throw new IllegalArgumentException("audience 仅允许 personal/organization/trial");
        }
        String status = body.path("status").asString("disabled");
        validateStatus(status);
        validateCurrency(body);
        boolean trial = "trial".equals(audience);
        BigDecimal price = trial ? BigDecimal.ZERO : requireDecimal(body, "price", false);
        String cycle = trial ? "one_time" : requireText(body, "billing_cycle");
        if (!CYCLES.contains(cycle)) {
            throw new IllegalArgumentException("billing_cycle 仅允许 one_time/monthly/yearly");
        }
        CreditsDecision decision;
        if (trial) {
            decision = new CreditsDecision(requireDecimal(body, "credits_included", true), "manual");
        } else {
            decision = resolveCredits(body, price, requireCurrentRatio());
        }
        BigDecimal credits = decision.credits();
        String creditsSource = decision.source();
        BigDecimal bonus = trial ? BigDecimal.ZERO : optionalDecimal(body, "bonus_credits", false);
        Integer validityDays = nullablePositiveInt(body, "validity_days");
        Integer seatCount = nullablePositiveInt(body, "seat_count");
        validateSeats(audience, seatCount);
        PlanDO row = new PlanDO(
                ShortId.next(),
                ShortId.next(),
                name,
                audience,
                status,
                price,
                "CNY",
                cycle,
                credits,
                creditsSource,
                bonus,
                validityDays,
                seatCount,
                1,
                null,
                null);
        return tx.execute(statusTx -> {
            if (trial && "active".equals(status)) {
                ensureNoOtherActiveTrial(null);
            }
            try {
                plans.insertPlan(row);
            } catch (DuplicateKeyException e) {
                throw activeTrialConflict(e);
            }
            PlanDO stored = requirePlan(row.id());
            audit.write("admin.plan.created", "plan", stored.id(), null, planView(stored));
            return planView(stored);
        });
    }

    public List<Map<String, Object>> list(String audience) {
        if (audience != null && !audience.isBlank() && !AUDIENCES.contains(audience)) {
            throw new IllegalArgumentException("audience 仅允许 personal/organization/trial");
        }
        return plans.listPlans(audience).stream().map(this::planView).toList();
    }

    public Map<String, Object> update(String planId, JsonNode body) {
        rejectUnknownFields(body, UPDATE_FIELDS);
        int expectedVersion = body.path("expected_config_version").canConvertToInt()
                ? body.path("expected_config_version").asInt()
                : -1;
        if (expectedVersion < 0) {
            throw new IllegalArgumentException("expected_config_version 必填且为整数");
        }
        validateCurrency(body);
        return tx.execute(statusTx -> {
            PlanDO current = plans.lockById(planId)
                    .orElseThrow(() -> new ApiException(
                            ApiError.ORDER_INVALID_STATE, HttpStatus.NOT_FOUND, "套餐不存在"));
            if (expectedVersion != current.configVersion()) {
                throw new ApiException(
                        ApiError.PLAN_CONFIG_CHANGED, HttpStatus.CONFLICT, "套餐配置已变更");
            }
            String name = body.has("name") ? requireText(body, "name") : current.name();
            if (body.has("audience") && !current.audience().equals(requireText(body, "audience"))) {
                throw new IllegalArgumentException("套餐受众创建后不可修改");
            }
            String audience = current.audience();
            String status = body.has("status")
                    ? body.path("status").asString(null)
                    : current.status();
            validateStatus(status);
            boolean trial = "trial".equals(audience);
            BigDecimal price = trial
                    ? BigDecimal.ZERO
                    : body.has("price")
                            ? requireDecimal(body, "price", false)
                            : current.price();
            String cycle = trial
                    ? "one_time"
                    : body.has("billing_cycle")
                            ? requireText(body, "billing_cycle")
                            : current.billingCycle();
            if (!CYCLES.contains(cycle)) {
                throw new IllegalArgumentException("billing_cycle 仅允许 one_time/monthly/yearly");
            }
            if (!cycle.equals(current.billingCycle()) && plans.hasCommercialReferences(planId)) {
                throw new ApiException(
                        ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT,
                        "已有订阅或订单的套餐不可修改计费周期");
            }
            BigDecimal credits;
            String creditsSource;
            if (trial) {
                credits = body.has("credits_included")
                        ? requireDecimal(body, "credits_included", true)
                        : current.creditsIncluded();
                creditsSource = "manual";
            } else if (!body.has("credits_included") || body.path("credits_included").isNull()) {
                // 更新为部分更新：省略积分时手工优惠保留且不读取比例，派生态按当前价格与比例重算
                if ("manual".equals(current.creditsSource())) {
                    credits = current.creditsIncluded();
                    creditsSource = "manual";
                } else {
                    credits = deriveCredits(price, requireCurrentRatio());
                    creditsSource = "derived";
                }
            } else {
                CreditsDecision decision = resolveCredits(body, price, requireCurrentRatio());
                credits = decision.credits();
                creditsSource = decision.source();
            }
            BigDecimal bonus = trial
                    ? BigDecimal.ZERO
                    : body.has("bonus_credits")
                            ? requireDecimal(body, "bonus_credits", false)
                            : current.bonusCredits();
            Integer validityDays = body.has("validity_days")
                    ? nullablePositiveInt(body, "validity_days")
                    : current.validityDays();
            Integer seatCount = body.has("seat_count")
                    ? nullablePositiveInt(body, "seat_count")
                    : current.seatCount();
            validateSeats(audience, seatCount);
            if (trial && "active".equals(status)) {
                ensureNoOtherActiveTrial(planId);
            }
            PlanDO updated = new PlanDO(
                    current.id(),
                    current.code(),
                    name,
                    audience,
                    status,
                    price,
                    "CNY",
                    cycle,
                    credits,
                    creditsSource,
                    bonus,
                    validityDays,
                    seatCount,
                    current.configVersion(),
                    current.createdAt(),
                    current.updatedAt());
            int changed;
            try {
                changed = plans.update(updated);
            } catch (DuplicateKeyException e) {
                throw activeTrialConflict(e);
            }
            if (changed == 0) {
                throw new ApiException(
                        ApiError.PLAN_CONFIG_CHANGED, HttpStatus.CONFLICT, "套餐配置已变更");
            }
            PlanDO stored = requirePlan(planId);
            audit.write(
                    "admin.plan.updated", "plan", planId, planView(current), planView(stored));
            return planView(stored);
        });
    }

    public PlanDO requirePlan(String planId) {
        return plans.findPlan(planId)
                .orElseThrow(() -> new ApiException(
                        ApiError.ORDER_INVALID_STATE, HttpStatus.NOT_FOUND, "套餐不存在"));
    }

    private void ensureNoOtherActiveTrial(String excludePlanId) {
        PlanDO active = plans.findActiveTrial().orElse(null);
        if (active != null && !active.id().equals(excludePlanId)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "同一时间仅允许一个在售体验套餐");
        }
    }

    private static RuntimeException activeTrialConflict(DuplicateKeyException e) {
        if (e.getMessage() != null && e.getMessage().contains("uq_plan_active_trial")) {
            return new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "同一时间仅允许一个在售体验套餐");
        }
        return e;
    }

    private Map<String, Object> planView(PlanDO plan) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("plan_id", plan.id());
        view.put("code", plan.code());
        view.put("name", plan.name());
        view.put("audience", plan.audience());
        view.put("status", plan.status());
        view.put("price", plan.price());
        view.put("currency", plan.currency());
        view.put("billing_cycle", plan.billingCycle());
        view.put("credits_included", plan.creditsIncluded());
        view.put("credits_source", plan.creditsSource());
        view.put("bonus_credits", plan.bonusCredits());
        view.put("validity_days", plan.validityDays());
        view.put("seat_count", plan.seatCount());
        view.put("config_version", plan.configVersion());
        view.put("created_at", timestampText(plan.createdAt()));
        view.put("updated_at", timestampText(plan.updatedAt()));
        return view;
    }

    private BigDecimal requireCurrentRatio() {
        return exchangeRatios.findLatest()
                .map(ExchangeRatioDO::ratio)
                .orElseThrow(() -> new ApiException(
                        ApiError.EXCHANGE_RATIO_UNSET,
                        HttpStatus.CONFLICT,
                        "平台兑换比例未设置，请先在系统设置「计费设置」维护"));
    }

    /**
     * 非体验套餐包含积分判定：未提交或与「价格 × 当前比例」派生值（4 位小数、四舍五入）相等记 derived；
     * 提交值不等时按手工优惠值（normalize 到 4 位小数）记 manual。
     */
    private static CreditsDecision resolveCredits(JsonNode body, BigDecimal price, BigDecimal ratio) {
        BigDecimal derived = deriveCredits(price, ratio);
        if (!body.has("credits_included") || body.path("credits_included").isNull()) {
            return new CreditsDecision(derived, "derived");
        }
        BigDecimal submitted = requireDecimal(body, "credits_included", false)
                .setScale(CREDITS_SCALE, RoundingMode.HALF_UP);
        if (submitted.compareTo(derived) == 0) {
            return new CreditsDecision(derived, "derived");
        }
        return new CreditsDecision(submitted, "manual");
    }

    private static BigDecimal deriveCredits(BigDecimal price, BigDecimal ratio) {
        return price.multiply(ratio).setScale(CREDITS_SCALE, RoundingMode.HALF_UP);
    }

    private record CreditsDecision(BigDecimal credits, String source) {}

    private static String timestampText(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant().toString();
    }

    private static void rejectUnknownFields(JsonNode body, Set<String> allowed) {
        for (String field : body.propertyNames()) {
            if (!allowed.contains(field)) {
                throw new IllegalArgumentException("套餐请求含未受理字段：" + field);
            }
        }
    }

    private static void validateStatus(String status) {
        if (status == null || !STATUSES.contains(status)) {
            throw new IllegalArgumentException("status 仅允许 active/disabled");
        }
    }

    private static void validateCurrency(JsonNode body) {
        if (body.has("currency") && !"CNY".equals(body.path("currency").asString(null))) {
            throw new IllegalArgumentException("currency 固定为 CNY");
        }
    }

    private static void validateSeats(String audience, Integer seatCount) {
        if ("organization".equals(audience)) {
            if (seatCount == null || seatCount <= 0) {
                throw new IllegalArgumentException("组织套餐必须配置正数固定席位");
            }
        } else if (seatCount != null) {
            throw new IllegalArgumentException("仅组织套餐可配置固定席位");
        }
    }

    private static String requireText(JsonNode body, String field) {
        String value = body.path(field).asString(null);
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " 必填");
        }
        if (value.length() > 128) {
            throw new IllegalArgumentException(field + " 超长（≤128）");
        }
        return value;
    }

    private static BigDecimal requireDecimal(JsonNode body, String field, boolean positive) {
        BigDecimal value = body.path(field).asDecimal(null);
        if (value == null || value.signum() < 0 || (positive && value.signum() == 0)) {
            throw new IllegalArgumentException(field + (positive ? " 必填且为正" : " 必填且非负"));
        }
        return value;
    }

    private static BigDecimal optionalDecimal(JsonNode body, String field, boolean positive) {
        if (!body.has(field) || body.path(field).isNull()) {
            return BigDecimal.ZERO;
        }
        return requireDecimal(body, field, positive);
    }

    private static Integer nullablePositiveInt(JsonNode body, String field) {
        JsonNode value = body.path(field);
        if (value.isMissingNode() || value.isNull()) {
            return null;
        }
        if (!value.canConvertToInt() || value.asInt() <= 0) {
            throw new IllegalArgumentException(field + " 必须为正整数");
        }
        return value.asInt();
    }
}
