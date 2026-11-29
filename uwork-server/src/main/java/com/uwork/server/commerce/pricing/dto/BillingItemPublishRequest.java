package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;
import java.time.Instant;

/** POST /api/v1/admin/billing-items 请求（非 token 计费项；§5.4.3）。 */
public record BillingItemPublishRequest(
        String item_key,
        BigDecimal credits_per_unit,
        String unit,
        Integer rate_version,
        Instant effective_from) {}
