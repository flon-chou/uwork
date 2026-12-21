package com.uwork.server.commerce.pricing.model;

import java.math.BigDecimal;
import java.time.Instant;

/** 平台价版本（business_model_price_version，模型级）：模型系数必填、兑换比例显式输入占位、平台价四维推导结果、生效区间。 */
public record ModelPriceVersionDO(
        String id,
        String modelId,
        int rateVersion,
        BigDecimal coefficient,
        BigDecimal exchangeRatio,
        BigDecimal inputUncachedCreditsPerKtok,
        BigDecimal cacheReadCreditsPerKtok,
        BigDecimal cacheWriteCreditsPerKtok,
        BigDecimal outputCreditsPerKtok,
        BigDecimal thinkingOutputCreditsPerKtok,
        BigDecimal minChargeCredits,
        Instant effectiveFrom,
        Instant effectiveTo) {

    public ModelPriceVersionDO {
        // 模型系数与兑换比例显式必填、无默认值（§5.4.1）
        if (coefficient == null || coefficient.signum() <= 0) {
            throw new IllegalArgumentException("模型系数必须显式填写且为正数");
        }
        if (exchangeRatio == null || exchangeRatio.signum() <= 0) {
            throw new IllegalArgumentException("兑换比例必须显式输入且为正数");
        }
    }
}
