package com.uwork.server.modelgateway.adapter.dto;

import com.uwork.server.commerce.pricing.dto.PricingView;
import com.uwork.server.commerce.pricing.dto.PricingView.TimeBandEntry;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

/** 管理端模型聚合视图：业务配置、适配元数据、用户价格与供应商成本。 */
public record AdminModelView(
        String model_id,
        String label,
        String display_name,
        String provider,
        Long context_size,
        List<String> supported_levels,
        String state,
        boolean is_available,
        String default_level,
        Integer default_window_tokens,
        String system_default_level,
        BigDecimal min_charge_credits,
        Integer rate_version,
        BigDecimal reference_price_credits_per_ktok,
        BigDecimal input_credits_per_ktok,
        BigDecimal output_credits_per_ktok,
        BigDecimal cache_read_credits_per_ktok,
        BigDecimal cache_write_credits_per_ktok,
        Boolean cache_in_prompt_tokens,
        Instant upcoming_effective_from,
        List<TimeBandEntry> time_bands,
        List<ProviderCost> provider_costs,
        List<String> channel_ids) {

    public record ProviderCost(
            String provider,
            String model_id,
            String currency,
            BigDecimal input_per_mtok,
            BigDecimal output_per_mtok,
            BigDecimal cache_read_per_mtok,
            BigDecimal cache_write_per_mtok,
            Instant effective_from,
            Instant effective_to) {}
}
