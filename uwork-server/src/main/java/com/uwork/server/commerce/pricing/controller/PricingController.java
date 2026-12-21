package com.uwork.server.commerce.pricing.controller;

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
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.commerce.pricing.service.PricingAnnounceConfig;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** 公开价格接口（GET /api/v1/pricing；免登录只读、只暴露平台价；upcoming＝Q-8 公告数据半边）。 */
@RestController
public class PricingController {

    private final PriceModelQueryService prices;
    private final ClockHolder clock;
    private final PricingAnnounceConfig announceConfig;

    public PricingController(
            PriceModelQueryService prices,
            ClockHolder clock,
            PricingAnnounceConfig announceConfig) {
        this.prices = prices;
        this.clock = clock;
        this.announceConfig = announceConfig;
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
        List<ModelPriceEntry> entries = new ArrayList<>();
        Map<String, ModelPriceVersionDO> effectiveByModel = new LinkedHashMap<>();
        int maxVersion = 0;
        for (ModelPriceVersionDO row : prices.listEffective(now)) {
            PriceModelQueryService.EffectivePrice effective =
                    prices.effectiveAt(row.modelId(), now).orElse(null);
            if (effective == null || !PriceModelCalculator.isComplete(effective.providerPrice())) {
                continue; // 无生效平台价/原价未补齐：不下发平台价，客户端显示「价格未配置」
            }
            effectiveByModel.put(row.modelId(), row);
            maxVersion = Math.max(maxVersion, row.rateVersion());
            entries.add(toModelEntry(row, effective));
        }
        // upcoming（Q-8 裁定）：提前窗口内未来生效版本＋新旧平台价对照；无未来版本时该字段不出现
        Instant until = now.plus(java.time.Duration.ofDays(announceConfig.announceLeadDays()));
        List<UpcomingEntry> upcoming = new ArrayList<>();
        for (ModelPriceVersionDO row : prices.listUpcoming(now, until)) {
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
            ModelPriceVersionDO row, PriceModelQueryService.EffectivePrice effective) {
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
                    row.thinkingOutputCreditsPerKtok()));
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
                    row.thinkingOutputCreditsPerKtok()));
        }
        return new ModelPriceEntry(
                row.modelId(),
                providerOf(row.modelId()),
                row.rateVersion(),
                row.effectiveFrom(),
                row.effectiveTo(),
                row.inputUncachedCreditsPerKtok(),
                row.cacheReadCreditsPerKtok(),
                row.cacheWriteCreditsPerKtok(),
                row.outputCreditsPerKtok(),
                row.thinkingOutputCreditsPerKtok(),
                row.minChargeCredits(),
                tiers,
                bands);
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
                row.inputUncachedCreditsPerKtok(),
                row.cacheReadCreditsPerKtok(),
                row.cacheWriteCreditsPerKtok(),
                row.outputCreditsPerKtok(),
                row.thinkingOutputCreditsPerKtok(),
                row.minChargeCredits());
    }
}
