package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;
import java.time.Instant;

/** POST /api/v1/admin/model-prices 请求：模型系数必填、兑换比例由服务端读取平台当前设置并冻结，平台价由服务端推导。 */
public record ModelPricePublishRequest(
        String model_id,
        BigDecimal coefficient,
        BigDecimal min_charge_credits,
        Instant effective_from) {}
