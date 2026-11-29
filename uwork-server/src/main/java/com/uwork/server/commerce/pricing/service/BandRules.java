package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.commerce.pricing.dao.PriceRepository.BandRow;
import com.uwork.server.commerce.pricing.service.TimeBandMatcher.TimeBandRule;
import java.util.List;

/** BandRow → TimeBandRule 换行器（匹配逻辑唯一在 TimeBandMatcher，§5.4.2 前置步骤）。 */
public final class BandRules {

    private BandRules() {}

    public static TimeBandRule toRule(BandRow band) {
        return new TimeBandRule(
                band.modelId(),
                band.bandStart(),
                band.bandEnd(),
                band.weekdays(),
                band.pricingMode(),
                band.multiplier(),
                band.inputPerKtok(),
                band.outputPerKtok(),
                band.cacheReadPerKtok(),
                band.cacheWritePerKtok(),
                band.rateVersion(),
                band.effectiveFrom(),
                band.effectiveTo(),
                band.status());
    }

    public static List<TimeBandRule> toRules(List<BandRow> bands) {
        return bands.stream().map(BandRules::toRule).toList();
    }
}
