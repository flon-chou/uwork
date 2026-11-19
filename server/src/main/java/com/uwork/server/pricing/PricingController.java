package com.uwork.server.pricing;

import com.uwork.server.pricing.PriceRepository.BandRow;
import com.uwork.server.pricing.PriceRepository.PriceRow;
import com.uwork.server.pricing.dto.DimensionPrices;
import com.uwork.server.pricing.dto.PricingView;
import com.uwork.server.pricing.dto.PricingView.ModelPriceEntry;
import com.uwork.server.pricing.dto.PricingView.TimeBandEntry;
import com.uwork.server.shared.ClockHolder;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** 公开价格接口（GET /api/v1/pricing；§5.7 免登录只读、版本缓存；倍率物化 §5.2.2 唯一口径）。 */
@RestController
public class PricingController {

    private final PriceRepository prices;
    private final ClockHolder clock;
    private final String baseModelId;

    public PricingController(
            PriceRepository prices,
            ClockHolder clock,
            @Value("${pricing.base_model_id:}") String baseModelId) {
        this.prices = prices;
        this.clock = clock;
        this.baseModelId = baseModelId == null || baseModelId.isBlank() ? null : baseModelId;
    }

    @GetMapping("/api/v1/pricing")
    public PricingView pricing() {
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
        return new PricingView(maxVersion, baseModelId, now, entries);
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
