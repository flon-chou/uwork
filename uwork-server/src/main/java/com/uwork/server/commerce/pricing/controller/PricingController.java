package com.uwork.server.commerce.pricing.controller;

import com.uwork.server.commerce.pricing.PricingAnnounceConfig;
import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.commerce.pricing.service.RatioMaterializer;
import com.uwork.server.commerce.pricing.dao.PriceRepository.BandRow;
import com.uwork.server.commerce.pricing.dao.PriceRepository.PriceRow;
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
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** 公开价格接口（GET /api/v1/pricing；§5.7 免登录只读、版本缓存；倍率物化 §5.2.2 唯一口径；upcoming＝Q-8）。 */
@RestController
public class PricingController {

    private final PriceRepository prices;
    private final ClockHolder clock;
    private final String baseModelId;
    private final PricingAnnounceConfig announceConfig;

    public PricingController(
            PriceRepository prices,
            ClockHolder clock,
            PricingAnnounceConfig announceConfig,
            @Value("${pricing.base_model_id:}") String baseModelId) {
        this.prices = prices;
        this.clock = clock;
        this.announceConfig = announceConfig;
        this.baseModelId = baseModelId == null || baseModelId.isBlank() ? null : baseModelId;
    }

    @GetMapping("/api/v1/pricing")
    public Map<String, Object> pricing() {
        PricingView view = buildView();
        // 无未来版本时 upcoming 字段不出现（Q-8 裁定行为；Jackson 3 注解包不在依赖面，用显式组装）
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("rate_version", view.rate_version());
        response.put("base_model_id", view.base_model_id());
        response.put("generated_at", view.generated_at());
        response.put("models", view.models());
        if (view.upcoming() != null && !view.upcoming().isEmpty()) {
            response.put("upcoming", view.upcoming());
        }
        return response;
    }

    private PricingView buildView() {
        Instant now = clock.now();
        List<PriceRow> effective = prices.listEffective(now);
        Map<String, DimensionPrices> byModel = new LinkedHashMap<>();
        int maxVersion = 0;
        for (PriceRow row : effective) {
            byModel.put(row.modelId(), toDimension(row));
            maxVersion = Math.max(maxVersion, row.rateVersion());
        }
        DimensionPrices base = baseModelId == null ? null : byModel.get(baseModelId);

        List<ModelPriceEntry> entries = new ArrayList<>();
        for (PriceRow row : effective) {
            List<BandRow> bands = prices.listEffectiveBands(row.modelId(), row.rateVersion(), now);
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
                            RatioMaterializer.ratio(toDimension(row), base),
                            bands.stream().map(PricingController::toBandEntry).toList()));
        }
        // upcoming（Q-8 裁定）：提前窗口内未来生效版本＋新旧四维价对照；无未来版本时该字段不出现
        Map<String, PriceRow> effectiveByModel = new LinkedHashMap<>();
        for (PriceRow row : effective) {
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
                baseModelId,
                now,
                entries,
                upcoming.isEmpty() ? null : upcoming);
    }

    private static com.uwork.server.commerce.pricing.dto.PricingView.PriceSnapshot toSnapshot(PriceRow row) {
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

    private static DimensionPrices toDimension(PriceRow row) {
        return new DimensionPrices(
                row.inputPerKtok(),
                row.outputPerKtok(),
                row.cacheReadPerKtok(),
                row.cacheWritePerKtok());
    }

    private static TimeBandEntry toBandEntry(BandRow band) {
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
