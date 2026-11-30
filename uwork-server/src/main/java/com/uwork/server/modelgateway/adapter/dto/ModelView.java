package com.uwork.server.modelgateway.adapter.dto;

import java.math.BigDecimal;

/** 模型目录消费面视图：部署状态、商业配置与生效用户价格。 */
public record ModelView(
        String model_id,
        String label,
        String provider,
        String icon_url,
        boolean is_available,
        String display_group,
        int sort_order,
        String default_level,
        EffectivePrice price) {

    /** 生效价格指针（business_model_price 当前生效版本；null＝未知，禁止填假值 §5.7）。 */
    public record EffectivePrice(
            int rate_version,
            BigDecimal input_credits_per_ktok,
            BigDecimal output_credits_per_ktok,
            BigDecimal cache_read_credits_per_ktok,
            BigDecimal cache_write_credits_per_ktok,
            BigDecimal min_charge_credits,
            boolean cache_in_prompt_tokens) {}
}
