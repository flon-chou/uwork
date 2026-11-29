package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;

/** POST /api/v1/admin/time-bands 请求（分时带发布；REQ-BILLING-11，重叠服务端拦截）。 */
public record TimeBandPublishRequest(
        String model_id,
        LocalTime band_start,
        LocalTime band_end,
        List<Integer> weekdays,
        String pricing_mode,
        BigDecimal multiplier,
        BigDecimal input_credits_per_ktok,
        BigDecimal output_credits_per_ktok,
        BigDecimal cache_read_credits_per_ktok,
        BigDecimal cache_write_credits_per_ktok,
        Integer rate_version,
        Instant effective_from,
        Instant effective_to) {}
