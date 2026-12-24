package com.uwork.server.commerce.pricing.model;

import com.uwork.server.common.BillingProfile;
import java.math.BigDecimal;
import java.time.Instant;

/** 平台价版本（business_model_price_version，模型级）：模型系数必填、兑换比例随发布冻结、平台价四维推导结果、生效区间与计价形态。 */
public record ModelPriceVersionDO(
        String id,
        String modelId,
        int rateVersion,
        BillingProfile billingProfile,
        BigDecimal coefficient,
        BigDecimal exchangeRatio,
        BigDecimal inputUncachedCreditsPerMtok,
        BigDecimal cacheReadCreditsPerMtok,
        BigDecimal cacheWriteCreditsPerMtok,
        BigDecimal outputCreditsPerMtok,
        BigDecimal thinkingOutputCreditsPerMtok,
        BigDecimal minChargeCredits,
        Instant effectiveFrom,
        Instant effectiveTo) {

    public ModelPriceVersionDO {
        billingProfile = billingProfile == null ? BillingProfile.UNKNOWN : billingProfile;
        // 模型系数与兑换比例必填且为正、无默认值（§5.4.1）
        if (coefficient == null || coefficient.signum() <= 0) {
            throw new IllegalArgumentException("模型系数必须显式填写且为正数");
        }
        if (exchangeRatio == null || exchangeRatio.signum() <= 0) {
            throw new IllegalArgumentException("兑换比例必须为正数");
        }
    }

    /** 兼容旧调用/历史版本：无 billing_profile 列值的版本按 unknown（fail-closed，不得用于新调用）。 */
    public ModelPriceVersionDO(
            String id, String modelId, int rateVersion, BigDecimal coefficient, BigDecimal exchangeRatio,
            BigDecimal inputUncachedCreditsPerMtok, BigDecimal cacheReadCreditsPerMtok,
            BigDecimal cacheWriteCreditsPerMtok, BigDecimal outputCreditsPerMtok,
            BigDecimal thinkingOutputCreditsPerMtok, BigDecimal minChargeCredits,
            Instant effectiveFrom, Instant effectiveTo) {
        this(id, modelId, rateVersion, BillingProfile.UNKNOWN, coefficient, exchangeRatio,
                inputUncachedCreditsPerMtok, cacheReadCreditsPerMtok, cacheWriteCreditsPerMtok,
                outputCreditsPerMtok, thinkingOutputCreditsPerMtok, minChargeCredits,
                effectiveFrom, effectiveTo);
    }
}
