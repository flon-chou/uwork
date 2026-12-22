package com.uwork.server.commerce.pricing.model;

import java.math.BigDecimal;

/**
 * 平台用量画像权重（system_usage_profile，平台级版本化最新行即当前生效；§5.7.1 / US-PLT-21）：
 * 只用于推导相对消耗参考（比较用），不参与计费、不冻结进价格版本。
 */
public record UsageProfile(
        BigDecimal inputWeight,
        BigDecimal outputWeight,
        BigDecimal cacheReadWeight,
        BigDecimal cacheWriteWeight) {

    private static final BigDecimal SUM_TOLERANCE = new BigDecimal("0.000001");

    /** 种子参考（V28 写入的 version=1 行 0.60/0.40/0/0）；运行时一律读库，不用它兜底。 */
    public static final UsageProfile DEFAULT_SEED = new UsageProfile(
            new BigDecimal("0.60"), new BigDecimal("0.40"), BigDecimal.ZERO, BigDecimal.ZERO);

    public UsageProfile {
        if (inputWeight == null || outputWeight == null
                || cacheReadWeight == null || cacheWriteWeight == null
                || inputWeight.signum() < 0 || outputWeight.signum() < 0
                || cacheReadWeight.signum() < 0 || cacheWriteWeight.signum() < 0
                || inputWeight.add(outputWeight).add(cacheReadWeight).add(cacheWriteWeight)
                        .subtract(BigDecimal.ONE).abs().compareTo(SUM_TOLERANCE) >= 0) {
            throw new IllegalArgumentException("画像权重须非负且和为 1");
        }
    }

    public static UsageProfile of(
            BigDecimal inputWeight,
            BigDecimal outputWeight,
            BigDecimal cacheReadWeight,
            BigDecimal cacheWriteWeight) {
        return new UsageProfile(inputWeight, outputWeight, cacheReadWeight, cacheWriteWeight);
    }
}
