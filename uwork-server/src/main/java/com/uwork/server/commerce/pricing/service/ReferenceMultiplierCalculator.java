package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.model.UsageProfile;
import java.math.BigDecimal;
import java.math.RoundingMode;

/**
 * 相对消耗参考纯计算（§5.7.1 / ADR-030；无状态、无 IO）：
 * 综合价 = 四维基础平台价按画像权重加权和（积分/百万 token），reference_multiplier = 综合价 ÷ 锚（800）。
 */
public final class ReferenceMultiplierCalculator {

    public static final BigDecimal ANCHOR_CREDITS_PER_MTOK = BigDecimal.valueOf(800);

    private ReferenceMultiplierCalculator() {}

    public static BigDecimal multiplier(DimensionPrices basePrices, UsageProfile profile) {
        if (basePrices == null || profile == null) return null;
        BigDecimal composite = basePrices.inputPerMtok().multiply(profile.inputWeight())
                .add(basePrices.outputPerMtok().multiply(profile.outputWeight()))
                .add(basePrices.cacheReadPerMtok().multiply(profile.cacheReadWeight()))
                .add(basePrices.cacheWritePerMtok().multiply(profile.cacheWriteWeight()));
        return composite.divide(ANCHOR_CREDITS_PER_MTOK, 4, RoundingMode.HALF_UP).stripTrailingZeros();
    }
}
