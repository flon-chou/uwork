package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;

/** 四维单价快照（积分/千 token；软件设计 §5.4.1 business_model_price_version 口径）。 */
public record DimensionPrices(
        BigDecimal inputPerKtok,
        BigDecimal outputPerKtok,
        BigDecimal cacheReadPerKtok,
        BigDecimal cacheWritePerKtok) {

    public DimensionPrices {
        inputPerKtok = inputPerKtok == null ? BigDecimal.ZERO : inputPerKtok;
        outputPerKtok = outputPerKtok == null ? BigDecimal.ZERO : outputPerKtok;
        cacheReadPerKtok = cacheReadPerKtok == null ? BigDecimal.ZERO : cacheReadPerKtok;
        cacheWritePerKtok = cacheWritePerKtok == null ? BigDecimal.ZERO : cacheWritePerKtok;
    }

    /** multiplier 模式：四维单价统一乘系数（分时规则 §5.4.2 前置步骤）。 */
    public DimensionPrices multiply(BigDecimal multiplier) {
        return new DimensionPrices(
                inputPerKtok.multiply(multiplier),
                outputPerKtok.multiply(multiplier),
                cacheReadPerKtok.multiply(multiplier),
                cacheWritePerKtok.multiply(multiplier));
    }
}
