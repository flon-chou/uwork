package com.uwork.server.modelgateway.adapter.dto;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

/** 模型目录消费面视图：业务默认值、平台适配元数据与生效用户价格。 */
public record ModelView(
        String model_id,
        String label,
        String provider,
        Long context_size,
        List<String> supported_levels,
        boolean is_available,
        String display_group,
        int sort_order,
        String default_level,
        Integer default_window_tokens,
        Map<String, Object> level_map,
        boolean thinking_ineffective_risk,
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
