package com.uwork.server.commerce.pricing.dto;

import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.List;

/** 供应商原价版本录入输入（不记录来源；币种与单位按上游真实值原样传入）。 */
public record ProviderPriceInput(
        String currency,
        String priceUnit,
        DimensionInput inputUncached,
        DimensionInput cacheRead,
        DimensionInput cacheWrite,
        DimensionInput output,
        BigDecimal thinkingOutputPrice,
        List<TierInput> tiers,
        List<TimeBandInput> timeBands) {

    /** 单维三态输入：priced 时 price 必填且 >=0（0＝真免费）；missing/declared_free 时 price 必须为 null。 */
    public record DimensionInput(PriceDimensionState state, BigDecimal price) {}

    /** 阶梯原价输入：按单次请求输入长度分档，up_to_input_tokens 覆盖该输入长度。 */
    public record TierInput(long upToInputTokens, BigDecimal inputUncachedPrice, BigDecimal cacheReadPrice,
            BigDecimal cacheWritePrice, BigDecimal outputPrice) {}

    /** 忙闲时段输入：按北京时间（UTC+8）匹配；跨零点由 band_start > band_end 表示；weekdays 1..7，空表示每天。 */
    public record TimeBandInput(String bandName, LocalTime bandStart, LocalTime bandEnd, List<Integer> weekdays,
            BigDecimal inputUncachedPrice, BigDecimal cacheReadPrice,
            BigDecimal cacheWritePrice, BigDecimal outputPrice) {}
}
