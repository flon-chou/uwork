package com.uwork.server.pricing.dto;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

/** 公开价格视图（GET /api/v1/pricing；§5.7 数据来源行——公开只读、版本缓存）。 */
public record PricingView(
        int rate_version,
        String base_model_id,
        Instant generated_at,
        List<ModelPriceEntry> models) {

    public record ModelPriceEntry(
            String model_id,
            String provider,
            int rate_version,
            Instant effective_from,
            Instant effective_to,
            BigDecimal input_credits_per_ktok,
            BigDecimal output_credits_per_ktok,
            BigDecimal cache_read_credits_per_ktok,
            BigDecimal cache_write_credits_per_ktok,
            BigDecimal min_charge_credits,
            boolean cache_in_prompt_tokens,
            BigDecimal ratio,
            List<TimeBandEntry> time_bands) {}

    public record TimeBandEntry(
            String id,
            String band_start,
            String band_end,
            List<Integer> weekdays,
            String pricing_mode,
            BigDecimal multiplier,
            BigDecimal input_credits_per_ktok,
            BigDecimal output_credits_per_ktok,
            BigDecimal cache_read_credits_per_ktok,
            BigDecimal cache_write_credits_per_ktok,
            int rate_version,
            Instant effective_from,
            Instant effective_to) {}
}
