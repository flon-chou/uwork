package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.List;

/**
 * 新价格模型纯计算（§5.4 价格三层；无状态、无 IO）。
 * 三态取值：priced＝原价（0 表示真免费）；declared_free＝按 0 计；missing＝未知（返回 null，不得当作 0）。
 * 平台价 = 原价 ÷ 1000 × 兑换比例 × 系数；兑换比例取自平台级设置并随发布冻结，系数必填，均无缺省值、无全局默认。
 */
public final class PriceModelCalculator {

    private static final BigDecimal THOUSAND = BigDecimal.valueOf(1000);
    private static final int PLATFORM_PRICE_SCALE = 6;

    /** 忙闲时段统一按北京时间（UTC+8）匹配；法定节假日按空闲本阶段未实现。 */
    public static final ZoneOffset TIME_BAND_ZONE = ZoneOffset.ofHours(8);

    private PriceModelCalculator() {}

    /** 校验模型系数：必填且为正，无缺省值。 */
    public static BigDecimal requireCoefficient(BigDecimal coefficient) {
        if (coefficient == null || coefficient.signum() <= 0) {
            throw new IllegalArgumentException("模型系数必须显式填写且为正数");
        }
        return coefficient;
    }

    /** 校验兑换比例（冻结值/发布输入）：必填、为正、无默认值。 */
    public static BigDecimal requireExchangeRatio(BigDecimal exchangeRatio) {
        if (exchangeRatio == null || exchangeRatio.signum() <= 0) {
            throw new IllegalArgumentException("兑换比例必须为正数");
        }
        return exchangeRatio;
    }

    /** 原价维度实际取值（provider 计价口径）：priced 取原价（可为 0），declared_free 取 0，missing 返回 null。 */
    public static BigDecimal providerPrice(PriceDimensionState state, BigDecimal price) {
        if (state == null) throw new IllegalArgumentException("价格维度状态必填");
        return switch (state) {
            case PRICED -> {
                if (price == null || price.signum() < 0) {
                    throw new IllegalArgumentException("有价维度必须提供非负原价");
                }
                yield price;
            }
            case DECLARED_FREE -> BigDecimal.ZERO;
            case MISSING -> null;
        };
    }

    /** 单维平台价推导（积分/千 token）：missing 返回 null（不得视作免费）；declared_free 按 0 计。 */
    public static BigDecimal platformUnitPrice(
            PriceDimensionState state, BigDecimal providerPrice, BigDecimal exchangeRatio, BigDecimal coefficient) {
        requireExchangeRatio(exchangeRatio);
        requireCoefficient(coefficient);
        BigDecimal effective = providerPrice(state, providerPrice);
        if (effective == null) return null;
        return effective.divide(THOUSAND)
                .multiply(exchangeRatio)
                .multiply(coefficient)
                .setScale(PLATFORM_PRICE_SCALE, RoundingMode.HALF_UP);
    }

    /** 四维是否均非 missing（未提供待补齐属告警态，模型不可用，不得进入快照）。 */
    public static boolean isComplete(ProviderPriceVersionDO provider) {
        return provider != null
                && provider.inputUncachedState() != PriceDimensionState.MISSING
                && provider.cacheReadState() != PriceDimensionState.MISSING
                && provider.cacheWriteState() != PriceDimensionState.MISSING
                && provider.outputState() != PriceDimensionState.MISSING;
    }

    /** 解析后的原价（missing 为 null）转平台单价：null 保持 null，不视为免费。 */
    public static BigDecimal platformFromResolved(
            BigDecimal providerPrice, BigDecimal exchangeRatio, BigDecimal coefficient) {
        requireExchangeRatio(exchangeRatio);
        requireCoefficient(coefficient);
        if (providerPrice == null) {
            return null;
        }
        return providerPrice.divide(THOUSAND)
                .multiply(exchangeRatio)
                .multiply(coefficient)
                .setScale(PLATFORM_PRICE_SCALE, RoundingMode.HALF_UP);
    }

    /** 四维平台价（missing 维度为 null）。 */
    public record PlatformPrices(
            BigDecimal inputUncached, BigDecimal cacheRead, BigDecimal cacheWrite, BigDecimal output,
            BigDecimal thinkingOutput) {}

    public static PlatformPrices derivePlatformPrices(
            ProviderPriceVersionDO provider, BigDecimal exchangeRatio, BigDecimal coefficient) {
        BigDecimal thinking = provider.thinkingOutputPrice() == null ? null
                : provider.outputState() == PriceDimensionState.PRICED
                        ? platformUnitPrice(PriceDimensionState.PRICED, provider.thinkingOutputPrice(),
                                exchangeRatio, coefficient)
                        : providerPrice(provider.outputState(), provider.outputPrice()) == null ? null
                                : BigDecimal.ZERO.setScale(PLATFORM_PRICE_SCALE);
        return new PlatformPrices(
                platformUnitPrice(provider.inputUncachedState(), provider.inputUncachedPrice(), exchangeRatio, coefficient),
                platformUnitPrice(provider.cacheReadState(), provider.cacheReadPrice(), exchangeRatio, coefficient),
                platformUnitPrice(provider.cacheWriteState(), provider.cacheWritePrice(), exchangeRatio, coefficient),
                platformUnitPrice(provider.outputState(), provider.outputPrice(), exchangeRatio, coefficient),
                thinking);
    }

    /** 阶梯命中：取 up_to_input_tokens 覆盖该次输入长度的最小档位；无阶梯或未命中返回 null（回落标准价）。 */
    public static ProviderPriceTierDO matchTier(List<ProviderPriceTierDO> tiers, long inputTokens) {
        if (inputTokens < 0) throw new IllegalArgumentException("输入长度不能为负");
        if (tiers == null || tiers.isEmpty()) return null;
        ProviderPriceTierDO matched = null;
        for (ProviderPriceTierDO tier : tiers) {
            if (tier.upToInputTokens() >= inputTokens
                    && (matched == null || tier.upToInputTokens() < matched.upToInputTokens())) {
                matched = tier;
            }
        }
        return matched;
    }

    /**
     * 忙闲时段命中：调用发生时刻统一换算为北京时间（UTC+8）后按星期与时段匹配
     * （支持跨零点：band_start > band_end 时覆盖 [start,24:00)∪[00:00,end)）；
     * 无可匹配日期约定不按全天处理（起止相同在录入校验拒绝；匹配面对存量异常行防御性拒绝）；
     * 无命中返回 null（回落标准价）。
     */
    public static ProviderPriceTimeBandDO matchTimeBand(List<ProviderPriceTimeBandDO> bands, Instant occurredAt) {
        if (bands == null || bands.isEmpty()) return null;
        if (occurredAt == null) throw new IllegalArgumentException("调用发生时刻必填");
        ZonedDateTime beijing = occurredAt.atZone(TIME_BAND_ZONE);
        LocalTime localTime = beijing.toLocalTime();
        int isoWeekday = beijing.getDayOfWeek().getValue();
        for (ProviderPriceTimeBandDO band : bands) {
            if (band.bandStart().equals(band.bandEnd())) {
                // 录入校验已拒绝起止相同，新库不产生该数据；存量异常行防御性拒绝，不静默回退标准价
                throw new IllegalArgumentException("忙闲时段起止不能相同（不按全天处理）");
            }
            if (!band.weekdays().isEmpty() && !band.weekdays().contains(isoWeekday)) continue;
            LocalTime start = band.bandStart();
            LocalTime end = band.bandEnd();
            boolean inBand;
            if (start.isAfter(end)) {
                inBand = !localTime.isBefore(start) || localTime.isBefore(end);
            } else {
                inBand = !localTime.isBefore(start) && localTime.isBefore(end);
            }
            if (inBand) return band;
        }
        return null;
    }

    /** 某次调用命中后的供应商原价四维（provider 计价口径；missing 维度为 null）。 */
    public record ResolvedProviderPrices(
            BigDecimal inputUncached, BigDecimal cacheRead, BigDecimal cacheWrite, BigDecimal output,
            boolean tierApplied, boolean timeBandApplied, boolean thinkingModeOutput) {}

    /**
     * 解析单次调用的供应商原价：基础价 → 阶梯（请求输入长度）→ 忙闲时段（北京时间时刻/星期）覆盖；
     * 思考模式输出价按是否输出思考过程判定（模式价，适用该轮全部输出）；未配置思考模式输出价时用基础输出价。
     * 输出维度为 missing 时保持 null，declared_free 时为 0。
     */
    public static ResolvedProviderPrices resolveProviderPrices(
            ProviderPriceVersionDO provider,
            List<ProviderPriceTierDO> tiers,
            List<ProviderPriceTimeBandDO> bands,
            long inputTokens,
            Instant occurredAt,
            boolean reasoningOutput) {
        BigDecimal input = providerPrice(provider.inputUncachedState(), provider.inputUncachedPrice());
        BigDecimal cacheRead = providerPrice(provider.cacheReadState(), provider.cacheReadPrice());
        BigDecimal cacheWrite = providerPrice(provider.cacheWriteState(), provider.cacheWritePrice());
        BigDecimal output = providerPrice(provider.outputState(), provider.outputPrice());
        boolean tierApplied = false;
        boolean bandApplied = false;
        if (provider.inputUncachedState() != PriceDimensionState.MISSING) {
            ProviderPriceTierDO tier = matchTier(tiers, inputTokens);
            if (tier != null) {
                tierApplied = true;
                input = tier.inputUncachedPrice();
                cacheRead = tier.cacheReadPrice();
                cacheWrite = tier.cacheWritePrice();
                output = tier.outputPrice();
            }
            ProviderPriceTimeBandDO band = matchTimeBand(bands, occurredAt);
            if (band != null) {
                bandApplied = true;
                input = band.inputUncachedPrice();
                cacheRead = band.cacheReadPrice();
                cacheWrite = band.cacheWritePrice();
                output = band.outputPrice();
            }
        }
        boolean thinkingModeOutput = false;
        if (provider.outputState() == PriceDimensionState.DECLARED_FREE) {
            output = BigDecimal.ZERO;
        } else if (provider.outputState() == PriceDimensionState.MISSING) {
            output = null;
        } else if (reasoningOutput && provider.thinkingOutputPrice() != null) {
            output = provider.thinkingOutputPrice();
            thinkingModeOutput = true;
        }
        return new ResolvedProviderPrices(input, cacheRead, cacheWrite, output,
                tierApplied, bandApplied, thinkingModeOutput);
    }
}
