package com.uwork.server.modelgateway.adapter.dto;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

/** 模型目录消费面视图：部署状态、商业配置、模型描述字段与生效平台价。 */
public record ModelView(
        String model_id,
        String label,
        String provider,
        String icon_url,
        boolean is_available,
        String display_group,
        int sort_order,
        String default_level,
        String model_purpose,
        String billing_profile,
        List<Integer> embedding_dimension_options,
        Integer embedding_dimension_default,
        EffectivePrice price) {

    /** 生效平台价指针（business_model_price_version 当前生效版本；null＝未配置，禁止填假值 §5.7）。 */
    public record EffectivePrice(
            int rate_version,
            Instant effective_from,
            Instant effective_to,
            BigDecimal input_uncached_credits_per_mtok,
            BigDecimal cache_read_credits_per_mtok,
            BigDecimal cache_write_credits_per_mtok,
            BigDecimal output_credits_per_mtok,
            BigDecimal thinking_output_credits_per_mtok,
            BigDecimal min_charge_credits) {}
}
