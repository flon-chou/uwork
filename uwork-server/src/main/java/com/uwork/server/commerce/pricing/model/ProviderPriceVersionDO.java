package com.uwork.server.commerce.pricing.model;

import com.uwork.server.common.BillingProfile;
import java.math.BigDecimal;

/** 供应商原价版本（business_provider_price_version，模型级、按 rate_version 版本化；不记录来源；生效区间随同版本平台价版本）。 */
public record ProviderPriceVersionDO(
        String id,
        String modelId,
        int rateVersion,
        String currency,
        String priceUnit,
        BillingProfile billingProfile,
        PriceDimensionState inputUncachedState,
        BigDecimal inputUncachedPrice,
        PriceDimensionState cacheReadState,
        BigDecimal cacheReadPrice,
        PriceDimensionState cacheWriteState,
        BigDecimal cacheWritePrice,
        PriceDimensionState outputState,
        BigDecimal outputPrice,
        BigDecimal thinkingOutputPrice) {

    public ProviderPriceVersionDO {
        billingProfile = billingProfile == null ? BillingProfile.UNKNOWN : billingProfile;
    }

    /** 兼容旧调用/历史版本：无 billing_profile 列值的版本按 unknown（fail-closed，不得用于新调用）。 */
    public ProviderPriceVersionDO(
            String id, String modelId, int rateVersion, String currency, String priceUnit,
            PriceDimensionState inputUncachedState, BigDecimal inputUncachedPrice,
            PriceDimensionState cacheReadState, BigDecimal cacheReadPrice,
            PriceDimensionState cacheWriteState, BigDecimal cacheWritePrice,
            PriceDimensionState outputState, BigDecimal outputPrice,
            BigDecimal thinkingOutputPrice) {
        this(id, modelId, rateVersion, currency, priceUnit, BillingProfile.UNKNOWN,
                inputUncachedState, inputUncachedPrice, cacheReadState, cacheReadPrice,
                cacheWriteState, cacheWritePrice, outputState, outputPrice, thinkingOutputPrice);
    }
}
