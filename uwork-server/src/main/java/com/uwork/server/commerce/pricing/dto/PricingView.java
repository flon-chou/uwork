package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

/** 公开价格视图（GET /api/v1/pricing；§5.7 公开只读、只暴露平台价，不含原价/系数/兑换比例；
 * upcoming 无未来版本时字段经控制器不出现）。 */
public record PricingView(
        int rate_version,
        Instant generated_at,
        List<ModelPriceEntry> models,
        List<UpcomingEntry> upcoming) {

    public record ModelPriceEntry(
            String model_id,
            String provider,
            int rate_version,
            Instant effective_from,
            Instant effective_to,
            BigDecimal input_uncached_credits_per_mtok,
            BigDecimal cache_read_credits_per_mtok,
            BigDecimal cache_write_credits_per_mtok,
            BigDecimal output_credits_per_mtok,
            BigDecimal thinking_output_credits_per_mtok,
            BigDecimal min_charge_credits,
            BigDecimal reference_multiplier,
            List<TierEntry> tiers,
            List<TimeBandEntry> time_bands) {}

    /** 阶梯平台价条目（按单次请求输入长度分档）。 */
    public record TierEntry(
            long up_to_input_tokens,
            BigDecimal input_uncached_credits_per_mtok,
            BigDecimal cache_read_credits_per_mtok,
            BigDecimal cache_write_credits_per_mtok,
            BigDecimal output_credits_per_mtok,
            BigDecimal thinking_output_credits_per_mtok) {}

    /** 忙闲时段平台价条目（按北京时间 UTC+8 匹配，支持跨零点）。 */
    public record TimeBandEntry(
            String band_name,
            String band_start,
            String band_end,
            List<Integer> weekdays,
            BigDecimal input_uncached_credits_per_mtok,
            BigDecimal cache_read_credits_per_mtok,
            BigDecimal cache_write_credits_per_mtok,
            BigDecimal output_credits_per_mtok,
            BigDecimal thinking_output_credits_per_mtok) {}

    /** 未来生效版本（生效时间＋新旧平台价对照；提前天数＝pricing.announce_lead_days）。 */
    public record UpcomingEntry(
            String model_id,
            int rate_version,
            Instant effective_from,
            PriceSnapshot old_price,
            PriceSnapshot new_price) {}

    public record PriceSnapshot(
            BigDecimal input_uncached_credits_per_mtok,
            BigDecimal cache_read_credits_per_mtok,
            BigDecimal cache_write_credits_per_mtok,
            BigDecimal output_credits_per_mtok,
            BigDecimal thinking_output_credits_per_mtok,
            BigDecimal min_charge_credits) {}
}
