package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.service.TimeBandMatcher;
import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.commerce.pricing.service.TimeBandMatcher.TimeBandRule;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import org.junit.jupiter.api.Test;

/** §5.10 算例 4 分时匹配与 §5.4.2 前置步骤判据（跨零点环绕、weekdays、多命中取序、无命中回落）。 */
class TimeBandMatcherTest {

    private static final DimensionPrices BASE_A = new DimensionPrices(
            new BigDecimal("1.7"), new BigDecimal("5.1"), new BigDecimal("0.17"), new BigDecimal("2.0"));

    private static final Instant EFFECTIVE_FROM = Instant.parse("2026-01-01T00:00:00Z");

    private static TimeBandRule nightHalfPrice() {
        return new TimeBandRule(
                "model-a",
                LocalTime.of(0, 0),
                LocalTime.of(8, 0),
                List.of(),
                "multiplier",
                new BigDecimal("0.5"),
                null,
                null,
                null,
                null,
                1,
                EFFECTIVE_FROM,
                null,
                "active");
    }

    @Test
    void 算例4_跨零点两段调用各自匹配各自时刻() {
        // 调用 1 发生在 23:35（UTC）：未命中 → 基础价
        DimensionPrices day = TimeBandMatcher.resolve(
                Instant.parse("2026-11-19T23:35:00Z"), "model-a", 1, List.of(nightHalfPrice()), BASE_A);
        assertThat(day.inputPerKtok().compareTo(new BigDecimal("1.7"))).isZero();
        assertThat(day.outputPerKtok().compareTo(new BigDecimal("5.1"))).isZero();

        // 调用 2 发生在 00:10（UTC）：命中 00:00–08:00 ×0.5
        DimensionPrices night = TimeBandMatcher.resolve(
                Instant.parse("2026-11-20T00:10:00Z"), "model-a", 1, List.of(nightHalfPrice()), BASE_A);
        assertThat(night.inputPerKtok().compareTo(new BigDecimal("0.85"))).isZero();
        assertThat(night.outputPerKtok().compareTo(new BigDecimal("2.55"))).isZero();
        assertThat(night.cacheReadPerKtok().compareTo(new BigDecimal("0.085"))).isZero();
        assertThat(night.cacheWritePerKtok().compareTo(new BigDecimal("1.0"))).isZero();
    }

    @Test
    void 跨零点环绕区间判定() {
        TimeBandRule wrap = new TimeBandRule(
                "model-a",
                LocalTime.of(22, 0),
                LocalTime.of(6, 0),
                List.of(),
                "multiplier",
                new BigDecimal("0.5"),
                null,
                null,
                null,
                null,
                1,
                EFFECTIVE_FROM,
                null,
                "active");
        assertThat(TimeBandMatcher.matchesBand(LocalTime.of(23, 0), wrap)).isTrue();
        assertThat(TimeBandMatcher.matchesBand(LocalTime.of(2, 30), wrap)).isTrue();
        assertThat(TimeBandMatcher.matchesBand(LocalTime.of(6, 0), wrap)).isFalse(); // 右开区间
        assertThat(TimeBandMatcher.matchesBand(LocalTime.of(12, 0), wrap)).isFalse();
    }

    @Test
    void weekdays过滤_空数组每天其余按星期() {
        // 2026-11-16 为周一（ISO day=1）、2026-11-17 为周二
        TimeBandRule mondayOnly = new TimeBandRule(
                "model-a",
                LocalTime.of(0, 0),
                LocalTime.of(8, 0),
                List.of(1),
                "multiplier",
                new BigDecimal("0.5"),
                null,
                null,
                null,
                null,
                1,
                EFFECTIVE_FROM,
                null,
                "active");
        DimensionPrices monday = TimeBandMatcher.resolve(
                Instant.parse("2026-11-16T01:00:00Z"), "model-a", 1, List.of(mondayOnly), BASE_A);
        assertThat(monday.inputPerKtok().compareTo(new BigDecimal("0.85"))).isZero();
        DimensionPrices tuesday = TimeBandMatcher.resolve(
                Instant.parse("2026-11-17T01:00:00Z"), "model-a", 1, List.of(mondayOnly), BASE_A);
        assertThat(tuesday.inputPerKtok().compareTo(new BigDecimal("1.7"))).isZero();
    }

    @Test
    void 多条命中_生效区间最新优先其后倍率更小者胜() {
        TimeBandRule older = new TimeBandRule(
                "model-a", LocalTime.of(0, 0), LocalTime.of(8, 0), List.of(), "multiplier",
                new BigDecimal("0.3"), null, null, null, null, 1,
                Instant.parse("2026-01-01T00:00:00Z"), null, "active");
        TimeBandRule newer = new TimeBandRule(
                "model-a", LocalTime.of(0, 0), LocalTime.of(8, 0), List.of(), "multiplier",
                new BigDecimal("0.7"), null, null, null, null, 1,
                Instant.parse("2026-06-01T00:00:00Z"), null, "active");
        DimensionPrices hit = TimeBandMatcher.resolve(
                Instant.parse("2026-11-20T02:00:00Z"), "model-a", 1, List.of(older, newer), BASE_A);
        assertThat(hit.inputPerKtok().compareTo(new BigDecimal("1.19"))).isZero(); // 1.7×0.7

        // 同生效区间：multiplier 更小者胜
        TimeBandRule sameWindow = new TimeBandRule(
                "model-a", LocalTime.of(0, 0), LocalTime.of(8, 0), List.of(), "multiplier",
                new BigDecimal("0.7"), null, null, null, null, 1,
                Instant.parse("2026-06-01T00:00:00Z"), null, "active");
        DimensionPrices tie = TimeBandMatcher.resolve(
                Instant.parse("2026-11-20T02:00:00Z"), "model-a", 1, List.of(newer, sameWindow, older), BASE_A);
        assertThat(tie.inputPerKtok().compareTo(new BigDecimal("1.19"))).isZero();
    }

    @Test
    void absolute模式自带四维单价() {
        TimeBandRule absolute = new TimeBandRule(
                "model-a", LocalTime.of(0, 0), LocalTime.of(8, 0), List.of(), "absolute",
                null, new BigDecimal("0.9"), new BigDecimal("2.7"), new BigDecimal("0.09"), new BigDecimal("1.0"),
                1, EFFECTIVE_FROM, null, "active");
        DimensionPrices hit = TimeBandMatcher.resolve(
                Instant.parse("2026-11-20T02:00:00Z"), "model-a", 1, List.of(absolute), BASE_A);
        assertThat(hit.inputPerKtok().compareTo(new BigDecimal("0.9"))).isZero();
        assertThat(hit.outputPerKtok().compareTo(new BigDecimal("2.7"))).isZero();
    }

    @Test
    void 模型版本生效区间与状态不匹配的规则被忽略() {
        TimeBandRule otherModel = nightHalfPrice().withModelId("model-b");
        TimeBandRule otherVersion = nightHalfPrice().withRateVersion(2);
        TimeBandRule retired = nightHalfPrice().withStatus("retired");
        TimeBandRule notYetEffective = nightHalfPrice()
                .withEffectiveFrom(Instant.parse("2027-01-01T00:00:00Z"));
        DimensionPrices hit = TimeBandMatcher.resolve(
                Instant.parse("2026-11-20T02:00:00Z"),
                "model-a",
                1,
                List.of(otherModel, otherVersion, retired, notYetEffective),
                BASE_A);
        assertThat(hit.inputPerKtok().compareTo(new BigDecimal("1.7"))).isZero(); // 全被忽略 → 基础价
    }

    @Test
    void 无命中回落基础价() {
        DimensionPrices hit = TimeBandMatcher.resolve(
                Instant.parse("2026-11-19T12:00:00Z"), "model-a", 1, List.of(nightHalfPrice()), BASE_A);
        assertThat(hit).usingRecursiveComparison().isEqualTo(BASE_A);
    }
}
