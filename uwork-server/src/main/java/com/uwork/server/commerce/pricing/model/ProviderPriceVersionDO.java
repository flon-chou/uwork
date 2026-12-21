package com.uwork.server.commerce.pricing.model;

import java.math.BigDecimal;

/** 供应商原价版本（business_provider_price_version，模型级、按 rate_version 版本化；不记录来源；生效区间随同版本平台价版本）。 */
public record ProviderPriceVersionDO(
        String id,
        String modelId,
        int rateVersion,
        String currency,
        String priceUnit,
        PriceDimensionState inputUncachedState,
        BigDecimal inputUncachedPrice,
        PriceDimensionState cacheReadState,
        BigDecimal cacheReadPrice,
        PriceDimensionState cacheWriteState,
        BigDecimal cacheWritePrice,
        PriceDimensionState outputState,
        BigDecimal outputPrice,
        BigDecimal thinkingOutputPrice) {}
