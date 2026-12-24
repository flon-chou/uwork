package com.uwork.server.modelgateway.adapter.dto;

import com.uwork.server.modelgateway.adapter.model.PriceTypeBinding;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/** 管理端模型聚合视图：运营配置、模型描述、供应商原价版本（含阶梯/忙闲时段）、模型系数与平台价。 */
public record AdminModelView(
        String model_id,
        String label,
        String display_name,
        String provider,
        String icon_url,
        String state,
        String default_state,
        String state_reason,
        String default_reason,
        boolean is_available,
        String default_level,
        String model_purpose,
        String billing_profile,
        List<Integer> dimension_options,
        Integer dimension_default,
        Integer effective_dimension,
        String descriptor_source,
        Map<String, PriceTypeBinding> price_type_bindings,
        Integer rate_version,
        Instant effective_from,
        Instant effective_to,
        Instant upcoming_effective_from,
        BigDecimal coefficient,
        BigDecimal exchange_ratio,
        BigDecimal min_charge_credits,
        BigDecimal input_uncached_credits_per_mtok,
        BigDecimal cache_read_credits_per_mtok,
        BigDecimal cache_write_credits_per_mtok,
        BigDecimal output_credits_per_mtok,
        BigDecimal thinking_output_credits_per_mtok,
        ProviderPriceView provider_price,
        List<String> channel_ids) {

    /** 供应商原价版本视图（最新版本，供运营查看与补齐；不含来源）。 */
    public record ProviderPriceView(
            Integer rate_version,
            String currency,
            String price_unit,
            String billing_profile,
            String input_uncached_state,
            BigDecimal input_uncached_price,
            String cache_read_state,
            BigDecimal cache_read_price,
            String cache_write_state,
            BigDecimal cache_write_price,
            String output_state,
            BigDecimal output_price,
            BigDecimal thinking_output_price,
            List<TierView> tiers,
            List<TimeBandView> time_bands) {}

    public record TierView(
            long up_to_input_tokens,
            BigDecimal input_uncached_price,
            BigDecimal cache_read_price,
            BigDecimal cache_write_price,
            BigDecimal output_price) {}

    public record TimeBandView(
            String band_name,
            String band_start,
            String band_end,
            List<Integer> weekdays,
            BigDecimal input_uncached_price,
            BigDecimal cache_read_price,
            BigDecimal cache_write_price,
            BigDecimal output_price) {}
}
