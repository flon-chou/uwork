package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

/** 公开价格视图（GET /api/v1/pricing；§5.7 数据来源行——公开只读、版本缓存；upcoming＝Q-8 公告数据半边，
 * 无未来版本时该字段经控制器不出现）。 */
public record PricingView(
        int rate_version,
        String base_model_id,
        Instant generated_at,
        List<ModelPriceEntry> models,
        List<UpcomingEntry> upcoming) {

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

    /** 未来生效版本（生效时间＋新旧四维价对照；提前天数＝pricing.announce_lead_days）。 */
    public record UpcomingEntry(
            String model_id,
            int rate_version,
            Instant effective_from,
            PriceSnapshot old_price,
            PriceSnapshot new_price) {}

    public record PriceSnapshot(
            BigDecimal input_credits_per_ktok,
            BigDecimal output_credits_per_ktok,
            BigDecimal cache_read_credits_per_ktok,
            BigDecimal cache_write_credits_per_ktok,
            BigDecimal min_charge_credits) {}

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
