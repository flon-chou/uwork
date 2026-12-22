package com.uwork.server.commerce.pricing.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

class UsageProfileTest {

    @Test
    void acceptsNonNegativeWeightsSummingToOneWithinTolerance() {
        UsageProfile profile = UsageProfile.of(
                new BigDecimal("0.60"), new BigDecimal("0.40"), BigDecimal.ZERO, BigDecimal.ZERO);
        assertThat(profile).isEqualTo(UsageProfile.DEFAULT_SEED);
        // 偏差 5e-7 < 1e-6 接受；偏差恰为 1e-6 拒绝（严格小于）
        UsageProfile near = UsageProfile.of(
                new BigDecimal("0.5000005"), new BigDecimal("0.5"), BigDecimal.ZERO, BigDecimal.ZERO);
        assertThat(near.inputWeight()).isEqualByComparingTo("0.5000005");
        assertThatThrownBy(() -> UsageProfile.of(
                new BigDecimal("0.500001"), new BigDecimal("0.5"), BigDecimal.ZERO, BigDecimal.ZERO))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("画像权重须非负且和为 1");
    }

    @Test
    void rejectsNegativeSumNotOneAndNull() {
        assertThatThrownBy(() -> UsageProfile.of(
                new BigDecimal("-0.1"), new BigDecimal("1.1"), BigDecimal.ZERO, BigDecimal.ZERO))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("画像权重须非负且和为 1");
        assertThatThrownBy(() -> UsageProfile.of(
                new BigDecimal("0.5"), new BigDecimal("0.6"), BigDecimal.ZERO, BigDecimal.ZERO))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("画像权重须非负且和为 1");
        assertThatThrownBy(() -> UsageProfile.of(
                new BigDecimal("0.6"), null, BigDecimal.ZERO, BigDecimal.ZERO))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("画像权重须非负且和为 1");
        assertThatThrownBy(() -> UsageProfile.of(
                null, new BigDecimal("0.4"), BigDecimal.ZERO, new BigDecimal("0.6")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("画像权重须非负且和为 1");
    }
}
