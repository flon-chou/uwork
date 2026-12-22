package com.uwork.server.commerce.pricing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 新价格模型纯计算（§5.4）：三态与 0 语义、平台价推导、阶梯/忙闲时段命中、思考模式输出价。 */
class PriceModelCalculatorTest {

    /** 显式输入：测试仅用于验证公式，不是平台兑换比例，不得作为默认值或写入数据。 */
    private static BigDecimal ratioInput(String v) {
        return new BigDecimal(v);
    }

    private static BigDecimal coefficientInput(String v) {
        return new BigDecimal(v);
    }

    private static ProviderPriceVersionDO provider(
            PriceDimensionState inputState, BigDecimal input,
            PriceDimensionState outputState, BigDecimal output,
            BigDecimal thinkingOutput) {
        return new ProviderPriceVersionDO("p1", "m1", 1, "USD", "每百万tokens",
                inputState, input, PriceDimensionState.PRICED, new BigDecimal("0.5"),
                PriceDimensionState.DECLARED_FREE, null, outputState, output, thinkingOutput);
    }

    @Test
    void triStateSemanticsAndZero() {
        assertThat(PriceModelCalculator.providerPrice(PriceDimensionState.PRICED, BigDecimal.ZERO))
                .isEqualByComparingTo("0");
        assertThat(PriceModelCalculator.providerPrice(PriceDimensionState.DECLARED_FREE, null))
                .isEqualByComparingTo("0");
        assertThat(PriceModelCalculator.providerPrice(PriceDimensionState.MISSING, null)).isNull();
        assertThatThrownBy(() -> PriceModelCalculator.providerPrice(PriceDimensionState.PRICED, null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> PriceModelCalculator.providerPrice(null, BigDecimal.ONE))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void missingNeverBecomesFreeAndDeclaredFreeCountsAsZero() {
        assertThat(PriceModelCalculator.platformUnitPrice(
                PriceDimensionState.MISSING, null, ratioInput("7"), coefficientInput("2"))).isNull();
        assertThat(PriceModelCalculator.platformUnitPrice(
                PriceDimensionState.DECLARED_FREE, null, ratioInput("7"), coefficientInput("2")))
                .isEqualByComparingTo("0");
        assertThat(PriceModelCalculator.platformUnitPrice(
                PriceDimensionState.PRICED, BigDecimal.ZERO, ratioInput("7"), coefficientInput("2")))
                .isEqualByComparingTo("0");
    }

    @Test
    void coefficientAndExchangeRatioAreExplicitRequiredInputs() {
        assertThatThrownBy(() -> PriceModelCalculator.requireCoefficient(null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> PriceModelCalculator.requireCoefficient(BigDecimal.ZERO))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> PriceModelCalculator.requireExchangeRatio(null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> PriceModelCalculator.requireExchangeRatio(BigDecimal.ZERO))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> PriceModelCalculator.platformUnitPrice(
                PriceDimensionState.PRICED, BigDecimal.ONE, null, coefficientInput("2")))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void platformPriceDerivedFromProviderPriceTimesRatioTimesCoefficient() {
        // 原价 × 兑换比例 × 系数（积分/百万 token）：3 × 7 × 2 = 42.000000
        BigDecimal platform = PriceModelCalculator.platformUnitPrice(
                PriceDimensionState.PRICED, new BigDecimal("3"), ratioInput("7"), coefficientInput("2"));
        assertThat(platform).isEqualByComparingTo("42.000000");
        // 改系数生成新结果（新版本同公式重算）
        BigDecimal raised = PriceModelCalculator.platformUnitPrice(
                PriceDimensionState.PRICED, new BigDecimal("3"), ratioInput("7"), coefficientInput("5"));
        assertThat(raised).isEqualByComparingTo("105.000000");
    }

    @Test
    void derivePlatformPricesKeepsMissingNullAndThinkingOutputOptional() {
        ProviderPriceVersionDO provider = provider(
                PriceDimensionState.PRICED, new BigDecimal("2"),
                PriceDimensionState.PRICED, new BigDecimal("4"), new BigDecimal("10"));
        var prices = PriceModelCalculator.derivePlatformPrices(provider, ratioInput("7"), coefficientInput("1"));
        assertThat(prices.inputUncached()).isEqualByComparingTo("14.000000");
        assertThat(prices.cacheWrite()).isEqualByComparingTo("0");
        assertThat(prices.output()).isEqualByComparingTo("28.000000");
        assertThat(prices.thinkingOutput()).isEqualByComparingTo("70.000000");

        ProviderPriceVersionDO missing = provider(
                PriceDimensionState.MISSING, null, PriceDimensionState.MISSING, null, null);
        var missingPrices = PriceModelCalculator.derivePlatformPrices(missing, ratioInput("7"), coefficientInput("1"));
        assertThat(missingPrices.inputUncached()).isNull();
        assertThat(missingPrices.output()).isNull();
        assertThat(missingPrices.thinkingOutput()).isNull();
    }

    @Test
    void tierMatchesByInputLengthAndFallsBackWhenNotCovered() {
        List<ProviderPriceTierDO> tiers = List.of(
                new ProviderPriceTierDO("t1", "m1", 1, 1000, new BigDecimal("1"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("2")),
                new ProviderPriceTierDO("t2", "m1", 1, 5000, new BigDecimal("0.8"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("1.6")));
        assertThat(PriceModelCalculator.matchTier(tiers, 500).upToInputTokens()).isEqualTo(1000);
        assertThat(PriceModelCalculator.matchTier(tiers, 1000).upToInputTokens()).isEqualTo(1000);
        assertThat(PriceModelCalculator.matchTier(tiers, 1500).upToInputTokens()).isEqualTo(5000);
        assertThat(PriceModelCalculator.matchTier(tiers, 5001)).isNull();
        assertThat(PriceModelCalculator.matchTier(List.of(), 10)).isNull();
        assertThatThrownBy(() -> PriceModelCalculator.matchTier(tiers, -1))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void timeBandMatchesBeijingTimeWeekdayAndCrossMidnight() {
        List<ProviderPriceTimeBandDO> bands = List.of(
                new ProviderPriceTimeBandDO("b-night", "m1", 1, "idle",
                        LocalTime.of(22, 0), LocalTime.of(6, 0), List.of(1, 2, 3, 4, 5),
                        new BigDecimal("0.5"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("1")),
                new ProviderPriceTimeBandDO("b-day", "m1", 1, "peak",
                        LocalTime.of(9, 0), LocalTime.of(18, 0), List.of(1, 2, 3, 4, 5),
                        new BigDecimal("1"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("2")));
        // 跨零点（按北京时间 UTC+8）：周一北京时间 23:30（UTC 15:30）与周二北京时间 05:00（UTC 周一 21:00）命中同一时段
        assertThat(PriceModelCalculator.matchTimeBand(bands, Instant.parse("2026-11-16T15:30:00Z")).bandName())
                .isEqualTo("idle");
        assertThat(PriceModelCalculator.matchTimeBand(bands, Instant.parse("2026-11-16T21:00:00Z")).bandName())
                .isEqualTo("idle");
        // 星期不匹配/时段未命中回落标准价（null）：北京时间周六 23:30
        assertThat(PriceModelCalculator.matchTimeBand(bands, Instant.parse("2026-11-21T15:30:00Z"))).isNull();
        // 北京时间周一 12:00 命中峰时；周一 20:00 未命中
        assertThat(PriceModelCalculator.matchTimeBand(bands, Instant.parse("2026-11-16T04:00:00Z")).bandName())
                .isEqualTo("peak");
        assertThat(PriceModelCalculator.matchTimeBand(bands, Instant.parse("2026-11-16T12:00:00Z"))).isNull();
        // 起止相同不按全天处理，匹配明确报错
        List<ProviderPriceTimeBandDO> equalBand = List.of(
                new ProviderPriceTimeBandDO("b-eq", "m1", 1, "all",
                        LocalTime.of(9, 0), LocalTime.of(9, 0), List.of(),
                        BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE));
        assertThatThrownBy(() -> PriceModelCalculator.matchTimeBand(equalBand, Instant.parse("2026-11-16T02:00:00Z")))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void resolveProviderPricesAppliesTierBandAndThinkingMode() {
        ProviderPriceVersionDO provider = provider(
                PriceDimensionState.PRICED, new BigDecimal("1"),
                PriceDimensionState.PRICED, new BigDecimal("2"), new BigDecimal("9"));
        List<ProviderPriceTierDO> tiers = List.of(
                new ProviderPriceTierDO("t1", "m1", 1, 1000, new BigDecimal("0.5"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("1")));
        List<ProviderPriceTimeBandDO> bands = List.of(
                new ProviderPriceTimeBandDO("b1", "m1", 1, "idle", LocalTime.of(22, 0), LocalTime.of(6, 0),
                        List.of(), new BigDecimal("0.25"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("0.5")));
        Instant mondayNoonBeijing = Instant.parse("2026-11-16T04:00:00Z");
        // 基础价（无阶梯、无时段命中：输入长度 5000 超过阶梯上限，北京时间 12:00 不在 22:00-06:00）
        var base = PriceModelCalculator.resolveProviderPrices(
                provider, tiers, bands, 5000, mondayNoonBeijing, false);
        assertThat(base.inputUncached()).isEqualByComparingTo("1");
        assertThat(base.output()).isEqualByComparingTo("2");
        assertThat(base.tierApplied()).isFalse();
        // 阶梯命中 1000 档
        var tier = PriceModelCalculator.resolveProviderPrices(
                provider, tiers, bands, 800, mondayNoonBeijing, false);
        assertThat(tier.inputUncached()).isEqualByComparingTo("0.5");
        assertThat(tier.output()).isEqualByComparingTo("1");
        assertThat(tier.tierApplied()).isTrue();
        // 跨零点时段命中（覆盖阶梯）
        var band = PriceModelCalculator.resolveProviderPrices(
                provider, tiers, bands, 800, Instant.parse("2026-11-16T15:10:00Z"), false);
        assertThat(band.timeBandApplied()).isTrue();
        assertThat(band.inputUncached()).isEqualByComparingTo("0.25");
        assertThat(band.output()).isEqualByComparingTo("0.5");
        // 思考模式输出价：本轮输出了思考过程 → 模式价适用全部输出；未输出 → 基础/时段输出价
        var thinking = PriceModelCalculator.resolveProviderPrices(
                provider, tiers, bands, 5000, mondayNoonBeijing, true);
        assertThat(thinking.thinkingModeOutput()).isTrue();
        assertThat(thinking.output()).isEqualByComparingTo("9");
        var noThinking = PriceModelCalculator.resolveProviderPrices(
                provider, tiers, bands, 5000, mondayNoonBeijing, false);
        assertThat(noThinking.thinkingModeOutput()).isFalse();
        assertThat(noThinking.output()).isEqualByComparingTo("2");
        // 输出维度 missing：即使配置了思考模式输出价也不得当作免费
        ProviderPriceVersionDO outputMissing = provider(
                PriceDimensionState.PRICED, BigDecimal.ONE, PriceDimensionState.MISSING, null, new BigDecimal("9"));
        var missing = PriceModelCalculator.resolveProviderPrices(
                outputMissing, List.of(), List.of(), 10, mondayNoonBeijing, true);
        assertThat(missing.output()).isNull();
    }
}
