package com.uwork.server.commerce.pricing.controller;

import com.uwork.server.commerce.pricing.service.PriceQueryService;
import com.uwork.server.commerce.pricing.service.PricingAnnounceConfig;
import com.uwork.server.commerce.pricing.service.ReferencePriceMaterializer;
import com.uwork.server.commerce.pricing.model.PriceBandDO;
import com.uwork.server.commerce.pricing.model.PriceDO;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.dto.PricingView;
import com.uwork.server.commerce.pricing.dto.PricingView.ModelPriceEntry;
import com.uwork.server.commerce.pricing.dto.PricingView.TimeBandEntry;
import com.uwork.server.common.ClockHolder;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** 公开价格接口（GET /api/v1/pricing；§5.7 免登录只读、版本缓存；参考结构单价 §5.2.2；upcoming＝Q-8）。 */
@RestController
public class PricingController {

    private final PriceQueryService prices;
    private final ClockHolder clock;
    private final PricingAnnounceConfig announceConfig;

    public PricingController(
            PriceQueryService prices,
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
        List<PriceDO> effective = prices.listEffective(now);
        int maxVersion = 0;
        for (PriceDO row : effective) {
            maxVersion = Math.max(maxVersion, row.rateVersion());
        }

        List<ModelPriceEntry> entries = new ArrayList<>();
        for (PriceDO row : effective) {
            List<PriceBandDO> bands = prices.listEffectiveBands(row.modelId(), row.rateVersion(), now);
            entries.add(
                    new ModelPriceEntry(
                            row.modelId(),
                            row.provider(),
                            row.rateVersion(),
                            row.effectiveFrom(),
                            row.effectiveTo(),
                            row.inputPerKtok(),
                            row.outputPerKtok(),
                            row.cacheReadPerKtok(),
                            row.cacheWritePerKtok(),
                            row.minChargeCredits(),
                            row.cacheInPromptTokens(),
                            ReferencePriceMaterializer.referencePrice(toDimension(row)),
                            bands.stream().map(PricingController::toBandEntry).toList()));
        }
        // upcoming（Q-8 裁定）：提前窗口内未来生效版本＋新旧四维价对照；无未来版本时该字段不出现
        Map<String, PriceDO> effectiveByModel = new LinkedHashMap<>();
        for (PriceDO row : effective) {
            effectiveByModel.put(row.modelId(), row);
        }
        Instant until = now.plus(java.time.Duration.ofDays(announceConfig.announceLeadDays()));
        List<com.uwork.server.commerce.pricing.dto.PricingView.UpcomingEntry> upcoming =
                prices.listUpcoming(now, until).stream()
                        .map(row -> new com.uwork.server.commerce.pricing.dto.PricingView.UpcomingEntry(
                                row.modelId(),
                                row.rateVersion(),
                                row.effectiveFrom(),
                                toSnapshot(effectiveByModel.get(row.modelId())),
                                toSnapshot(row)))
                        .toList();
        return new PricingView(
                maxVersion,
                now,
                entries,
                upcoming.isEmpty() ? null : upcoming);
    }

    private static com.uwork.server.commerce.pricing.dto.PricingView.PriceSnapshot toSnapshot(PriceDO row) {
        if (row == null) {
            return null;
        }
        return new com.uwork.server.commerce.pricing.dto.PricingView.PriceSnapshot(
                row.inputPerKtok(),
                row.outputPerKtok(),
                row.cacheReadPerKtok(),
                row.cacheWritePerKtok(),
                row.minChargeCredits());
    }

    private static DimensionPrices toDimension(PriceDO row) {
        return new DimensionPrices(
                row.inputPerKtok(),
                row.outputPerKtok(),
                row.cacheReadPerKtok(),
                row.cacheWritePerKtok());
    }

    private static TimeBandEntry toBandEntry(PriceBandDO band) {
        return new TimeBandEntry(
                band.id(),
                band.bandStart().toString(),
                band.bandEnd().toString(),
                band.weekdays(),
                band.pricingMode(),
                band.multiplier(),
                band.inputPerKtok(),
                band.outputPerKtok(),
                band.cacheReadPerKtok(),
                band.cacheWritePerKtok(),
                band.rateVersion(),
                band.effectiveFrom(),
                band.effectiveTo());
    }
}
