package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;

/** 四维单价快照（积分/百万 token；软件设计 §5.4.1 business_model_price_version 口径）。 */
public record DimensionPrices(
        BigDecimal inputPerMtok,
        BigDecimal outputPerMtok,
        BigDecimal cacheReadPerMtok,
        BigDecimal cacheWritePerMtok) {

    public DimensionPrices {
        inputPerMtok = inputPerMtok == null ? BigDecimal.ZERO : inputPerMtok;
        outputPerMtok = outputPerMtok == null ? BigDecimal.ZERO : outputPerMtok;
        cacheReadPerMtok = cacheReadPerMtok == null ? BigDecimal.ZERO : cacheReadPerMtok;
        cacheWritePerMtok = cacheWritePerMtok == null ? BigDecimal.ZERO : cacheWritePerMtok;
    }

    /** multiplier 模式：四维单价统一乘系数（分时规则 §5.4.2 前置步骤）。 */
    public DimensionPrices multiply(BigDecimal multiplier) {
        return new DimensionPrices(
                inputPerMtok.multiply(multiplier),
                outputPerMtok.multiply(multiplier),
                cacheReadPerMtok.multiply(multiplier),
                cacheWritePerMtok.multiply(multiplier));
    }
}
