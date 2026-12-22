package com.uwork.server.commerce.pricing.model;

import java.math.BigDecimal;
import java.time.Instant;

/** 平台积分兑换比例版本（system_exchange_ratio）：最新行即当前生效比例，立即生效。 */
public record ExchangeRatioDO(
        int version,
        BigDecimal ratio,
        String updatedBy,
        Instant createdAt) {

    public ExchangeRatioDO {
        if (ratio == null || ratio.signum() <= 0) {
            throw new IllegalArgumentException("兑换比例必须为正数");
        }
    }
}
