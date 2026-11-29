package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;
import java.time.Instant;

/** POST /api/v1/admin/model-prices 请求（§6.9 登记；rate_version 服务端递增，版本化发布不可变）。 */
public record ModelPricePublishRequest(
        String model_id,
        String provider,
        Boolean cache_in_prompt_tokens,
        BigDecimal input_credits_per_ktok,
        BigDecimal output_credits_per_ktok,
        BigDecimal cache_read_credits_per_ktok,
        BigDecimal cache_write_credits_per_ktok,
        BigDecimal min_charge_credits,
        Instant effective_from,
        Instant effective_to) {}
