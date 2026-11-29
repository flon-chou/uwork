package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.dto.TokenUsage;
import java.math.BigDecimal;
import java.math.MathContext;
import java.math.RoundingMode;
import java.util.List;

/** 倍率物化（§5.2.2 唯一口径：结构单价＝(3×输入＋1×输出)÷4，经 PricingCalculator.rawCredits 换算）。 */
public final class RatioMaterializer {

    /** 基准结构用量：输入 3000 / 输出 1000（千 token 口径即 3:1，§5.2.2 基准结构）。 */
    private static final TokenUsage BASE_STRUCTURE = new TokenUsage(3000L, 1000L, null, null);

    private RatioMaterializer() {}

    /** 结构单价（积分/千 token 基准结构）。 */
    public static BigDecimal structurePrice(DimensionPrices prices) {
        return PricingCalculator.rawCredits(BASE_STRUCTURE, prices, List.of(), false);
    }

    /** 倍率＝结构单价(模型)÷结构单价(基准)；基准缺失或为零返回 null（「未知」，禁止填假值 §5.7）。 */
    public static BigDecimal ratio(DimensionPrices model, DimensionPrices base) {
        if (model == null || base == null) {
            return null;
        }
        BigDecimal basePrice = structurePrice(base);
        if (basePrice.signum() <= 0) {
            return null;
        }
        return structurePrice(model)
                .divide(basePrice, MathContext.DECIMAL64)
                .setScale(4, RoundingMode.HALF_UP);
    }
}
