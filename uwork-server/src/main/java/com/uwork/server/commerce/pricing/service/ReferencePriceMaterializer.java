package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.dto.TokenUsage;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.List;

/** 参考结构单价的展示物化（固定输入输出 3:1，不参与实际计费）。 */
public final class ReferencePriceMaterializer {

    private static final TokenUsage REFERENCE_STRUCTURE = new TokenUsage(3000L, 1000L, null, null);
    private static final BigDecimal STRUCTURE_PARTS = BigDecimal.valueOf(4);

    private ReferencePriceMaterializer() {}

    /** 按生效四维价计算积分/千 token 参考价，保留四位小数。 */
    public static BigDecimal referencePrice(DimensionPrices prices) {
        return PricingCalculator.rawCredits(REFERENCE_STRUCTURE, prices, List.of(), false)
                .divide(STRUCTURE_PARTS)
                .setScale(4, RoundingMode.HALF_UP);
    }
}
