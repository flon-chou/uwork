package com.uwork.server.commerce.pricing.model;

import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.List;

/** 忙闲时段原价（business_provider_price_time_band）：时段（支持跨零点，按北京时间 UTC+8 匹配）＋星期。 */
public record ProviderPriceTimeBandDO(
        String id,
        String modelId,
        int rateVersion,
        String bandName,
        LocalTime bandStart,
        LocalTime bandEnd,
        List<Integer> weekdays,
        BigDecimal inputUncachedPrice,
        BigDecimal cacheReadPrice,
        BigDecimal cacheWritePrice,
        BigDecimal outputPrice) {}
