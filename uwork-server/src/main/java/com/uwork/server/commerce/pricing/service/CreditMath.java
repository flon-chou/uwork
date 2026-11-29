package com.uwork.server.commerce.pricing.service;

import java.math.BigDecimal;
import java.math.RoundingMode;

/** 积分取整（软件设计 §5.2.1：账本 DECIMAL(20,4)，ceil4＝向上保留 4 位）。 */
public final class CreditMath {

    private CreditMath() {}

    public static BigDecimal ceil4(BigDecimal value) {
        return value.setScale(4, RoundingMode.CEILING);
    }
}
