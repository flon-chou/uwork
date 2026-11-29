package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;
import java.time.Instant;

/** POST /api/v1/admin/provider-prices 请求（上游成本行，供定价推导与毛利核算；§5.4.1）。 */
public record ProviderPricePublishRequest(
        String provider,
        String model_id,
        String currency,
        BigDecimal input_per_mtok,
        BigDecimal output_per_mtok,
        BigDecimal cache_read_per_mtok,
        BigDecimal cache_write_per_mtok,
        String source_url,
        Instant effective_from,
        Instant effective_to) {}
