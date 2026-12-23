package com.uwork.server.commerce.pricing.controller;

import com.uwork.server.commerce.model.ModelClassification;
import com.uwork.server.commerce.model.ModelClassificationPort;
import com.uwork.server.commerce.model.ModelKind;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.dto.PricingView;
import com.uwork.server.commerce.pricing.dto.PricingView.ModelPriceEntry;
import com.uwork.server.commerce.pricing.dto.PricingView.PriceSnapshot;
import com.uwork.server.commerce.pricing.dto.PricingView.TimeBandEntry;
import com.uwork.server.commerce.pricing.dto.PricingView.TierEntry;
import com.uwork.server.commerce.pricing.dto.PricingView.UpcomingEntry;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.model.UsageProfile;
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.commerce.pricing.service.PricingAnnounceConfig;
import com.uwork.server.commerce.pricing.service.ReferenceMultiplierCalculator;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** 公开价格接口（GET /api/v1/pricing；免登录只读、只暴露平台价；upcoming＝Q-8 公告数据半边）。 */
@RestController
public class PricingController {

    private final PriceModelQueryService prices;
    private final ClockHolder clock;
    private final PricingAnnounceConfig announceConfig;
    private final ModelClassificationPort classification;

    public PricingController(
            PriceModelQueryService prices,
            ClockHolder clock,
            PricingAnnounceConfig announceConfig,
            ModelClassificationPort classification) {
        this.prices = prices;
        this.clock = clock;
        this.announceConfig = announceConfig;
        this.classification = classification;
    }

    @GetMapping("/api/v1/pricing")
    public Map<String, Object> pricing() {
        PricingView view = buildView();
        // 无未来版本时 upcoming 字段不出现（Q-8 裁定行为；Jackson 3 注解包不在依赖面，用显式组装）
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("rate_version", view.rate_version());
        response.put("generated_at", view.generated_at());
        response.put("models", view.models());
        if (view.upcoming() != null && !view.upcoming().isEmpty()) {
            response.put("upcoming", view.upcoming());
        }
        return response;
    }

    private PricingView buildView() {
        Instant now = clock.now();
        // 画像缺失（数据异常）时公共接口保持 200，所有模型 reference_multiplier 为 null
        UsageProfile profile = prices.latestUsageProfile().orElse(null);
        Instant until = now.plus(java.time.Duration.ofDays(announceConfig.announceLeadDays()));
        List<ModelPriceVersionDO> effectiveRows = prices.listEffective(now);
        List<ModelPriceVersionDO> upcomingRows = prices.listUpcoming(now, until);
        Set<String> classifiedIds = new LinkedHashSet<>();
        effectiveRows.forEach(row -> classifiedIds.add(row.modelId()));
        upcomingRows.forEach(row -> classifiedIds.add(row.modelId()));
        Map<String, ModelClassification> classifications = classification.classifyAll(classifiedIds);
        List<ModelPriceEntry> entries = new ArrayList<>();
        Map<String, ModelPriceVersionDO> effectiveByModel = new LinkedHashMap<>();
        int maxVersion = 0;
        for (ModelPriceVersionDO row : effectiveRows) {
            if (classifications.get(row.modelId()).kind() != ModelKind.CHAT) {
                continue; // 向量/重排模型不作为用户可售模型公开展示
            }
            PriceModelQueryService.EffectivePrice effective =
                    prices.effectiveAt(row.modelId(), now).orElse(null);
            if (effective == null || !PriceModelCalculator.isComplete(effective.providerPrice())) {
                continue; // 无生效平台价/原价未补齐：不下发平台价，客户端显示「价格未配置」
            }
            effectiveByModel.put(row.modelId(), row);
            maxVersion = Math.max(maxVersion, row.rateVersion());
            entries.add(toModelEntry(row, effective, profile));
        }
        // upcoming（Q-8 裁定）：提前窗口内未来生效版本＋新旧平台价对照；无未来版本时该字段不出现
        List<UpcomingEntry> upcoming = new ArrayList<>();
        for (ModelPriceVersionDO row : upcomingRows) {
            if (classifications.get(row.modelId()).kind() != ModelKind.CHAT) {
                continue;
            }
            ProviderPriceVersionDO provider = prices.findProviderPrice(row.modelId(), row.rateVersion())
                    .orElse(null);
            if (!PriceModelCalculator.isComplete(provider)) {
                continue;
            }
            upcoming.add(new UpcomingEntry(
                    row.modelId(),
                    row.rateVersion(),
                    row.effectiveFrom(),
                    toSnapshot(effectiveByModel.get(row.modelId())),
                    toSnapshot(row)));
        }
        return new PricingView(maxVersion, now, entries, upcoming.isEmpty() ? null : upcoming);
    }

    private static ModelPriceEntry toModelEntry(
            ModelPriceVersionDO row,
            PriceModelQueryService.EffectivePrice effective,
            UsageProfile profile) {
        ProviderPriceVersionDO provider = effective.providerPrice();
        BigDecimal ratio = row.exchangeRatio();
        BigDecimal coefficient = row.coefficient();
        List<TierEntry> tiers = new ArrayList<>();
        for (ProviderPriceTierDO tier : effective.tiers()) {
            tiers.add(new TierEntry(
                    tier.upToInputTokens(),
                    PriceModelCalculator.platformFromResolved(tier.inputUncachedPrice(), ratio, coefficient),
                    PriceModelCalculator.platformFromResolved(tier.cacheReadPrice(), ratio, coefficient),
                    PriceModelCalculator.platformFromResolved(tier.cacheWritePrice(), ratio, coefficient),
                    PriceModelCalculator.platformFromResolved(tier.outputPrice(), ratio, coefficient),
                    row.thinkingOutputCreditsPerMtok()));
        }
        List<TimeBandEntry> bands = new ArrayList<>();
        for (ProviderPriceTimeBandDO band : effective.timeBands()) {
            bands.add(new TimeBandEntry(
                    band.bandName(),
                    band.bandStart().toString(),
                    band.bandEnd().toString(),
                    band.weekdays(),
                    PriceModelCalculator.platformFromResolved(band.inputUncachedPrice(), ratio, coefficient),
                    PriceModelCalculator.platformFromResolved(band.cacheReadPrice(), ratio, coefficient),
                    PriceModelCalculator.platformFromResolved(band.cacheWritePrice(), ratio, coefficient),
                    PriceModelCalculator.platformFromResolved(band.outputPrice(), ratio, coefficient),
                    row.thinkingOutputCreditsPerMtok()));
        }
        return new ModelPriceEntry(
                row.modelId(),
                providerOf(row.modelId()),
                row.rateVersion(),
                row.effectiveFrom(),
                row.effectiveTo(),
                row.inputUncachedCreditsPerMtok(),
                row.cacheReadCreditsPerMtok(),
                row.cacheWriteCreditsPerMtok(),
                row.outputCreditsPerMtok(),
                row.thinkingOutputCreditsPerMtok(),
                row.minChargeCredits(),
                referenceMultiplier(row, profile),
                tiers,
                bands);
    }

    /** 四维基础平台价任一为 null 时不构造 DimensionPrices（其紧凑构造器会把 null 归零成假倍率）。 */
    private static BigDecimal referenceMultiplier(
            ModelPriceVersionDO row, UsageProfile profile) {
        BigDecimal input = row.inputUncachedCreditsPerMtok();
        BigDecimal output = row.outputCreditsPerMtok();
        BigDecimal cacheRead = row.cacheReadCreditsPerMtok();
        BigDecimal cacheWrite = row.cacheWriteCreditsPerMtok();
        DimensionPrices basePrices = input == null || output == null
                || cacheRead == null || cacheWrite == null
                ? null
                : new DimensionPrices(input, output, cacheRead, cacheWrite);
        return ReferenceMultiplierCalculator.multiplier(basePrices, profile);
    }

    private static String providerOf(String modelId) {
        int slash = modelId.indexOf('/');
        return slash > 0 ? modelId.substring(0, slash) : "";
    }

    private static PriceSnapshot toSnapshot(ModelPriceVersionDO row) {
        if (row == null) {
            return null;
        }
        return new PriceSnapshot(
                row.inputUncachedCreditsPerMtok(),
                row.cacheReadCreditsPerMtok(),
                row.cacheWriteCreditsPerMtok(),
                row.outputCreditsPerMtok(),
                row.thinkingOutputCreditsPerMtok(),
                row.minChargeCredits());
    }
}
