package com.uwork.server.commerce.pricing.model;

import java.math.BigDecimal;

/** 阶梯原价（business_provider_price_tier）：按单次请求输入长度分档（up_to_input_tokens 覆盖该输入长度）。 */
public record ProviderPriceTierDO(
        String id,
        String modelId,
        int rateVersion,
        long upToInputTokens,
        BigDecimal inputUncachedPrice,
        BigDecimal cacheReadPrice,
        BigDecimal cacheWritePrice,
        BigDecimal outputPrice) {}
