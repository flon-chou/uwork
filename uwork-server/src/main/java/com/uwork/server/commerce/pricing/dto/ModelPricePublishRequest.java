package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;
import java.time.Instant;

/** POST /api/v1/admin/model-prices 请求：模型系数必填、兑换比例显式输入占位，平台价由服务端推导。 */
public record ModelPricePublishRequest(
        String model_id,
        BigDecimal coefficient,
        BigDecimal exchange_ratio,
        BigDecimal min_charge_credits,
        Instant effective_from) {}
