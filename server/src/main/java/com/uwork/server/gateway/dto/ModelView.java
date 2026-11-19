package com.uwork.server.gateway.dto;

import java.math.BigDecimal;

/** 模型目录消费面视图（GET /api/v1/models；覆盖层＋生效价格指针；官方卡字段由客户端合并、本接口不伪造，§9.2）。 */
public record ModelView(
        String model_id,
        boolean is_available,
        String display_group,
        int sort_order,
        String default_level,
        BigDecimal default_window_ratio,
        Object level_map,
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
