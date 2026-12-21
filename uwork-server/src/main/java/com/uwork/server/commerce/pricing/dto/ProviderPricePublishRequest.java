package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.List;

/** POST /api/v1/admin/provider-prices 请求（原价版本服务端递增；维度三态与可选思考模式输出价/阶梯/忙闲时段）。 */
public record ProviderPricePublishRequest(
        String model_id,
        String currency,
        String price_unit,
        String input_uncached_state,
        BigDecimal input_uncached_price,
        String cache_read_state,
        BigDecimal cache_read_price,
        String cache_write_state,
        BigDecimal cache_write_price,
        String output_state,
        BigDecimal output_price,
        BigDecimal thinking_output_price,
        List<TierInput> tiers,
        List<TimeBandInput> time_bands) {

    public record TierInput(
            long up_to_input_tokens,
            BigDecimal input_uncached_price,
            BigDecimal cache_read_price,
            BigDecimal cache_write_price,
            BigDecimal output_price) {}

    public record TimeBandInput(
            String band_name,
            LocalTime band_start,
            LocalTime band_end,
            List<Integer> weekdays,
            BigDecimal input_uncached_price,
            BigDecimal cache_read_price,
            BigDecimal cache_write_price,
            BigDecimal output_price) {}
}
