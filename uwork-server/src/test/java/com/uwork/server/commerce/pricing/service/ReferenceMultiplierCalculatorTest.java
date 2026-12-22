package com.uwork.server.commerce.pricing.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.model.UsageProfile;
import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

class ReferenceMultiplierCalculatorTest {

    @Test
    void defaultSeedWeightsMapInput500Output2000To1375() {
        DimensionPrices prices = new DimensionPrices(
                new BigDecimal("500"), new BigDecimal("2000"), BigDecimal.ZERO, BigDecimal.ZERO);
        BigDecimal multiplier = ReferenceMultiplierCalculator.multiplier(
                prices, UsageProfile.DEFAULT_SEED);
        // 0.6×500 + 0.4×2000 = 1100；1100 ÷ 800 = 1.375
        assertThat(multiplier).isEqualByComparingTo("1.375");
        assertThat(multiplier.toPlainString()).isEqualTo("1.375");
    }

    @Test
    void customWeightsApplyToAllFourDimensionsAndRoundHalfUpToFourDecimals() {
        DimensionPrices prices = new DimensionPrices(
                new BigDecimal("500"), new BigDecimal("2000"),
                new BigDecimal("50"), new BigDecimal("400"));
        UsageProfile profile = UsageProfile.of(
                new BigDecimal("0.5"), new BigDecimal("0.3"),
                new BigDecimal("0.1"), new BigDecimal("0.1"));
        // 0.5×500 + 0.3×2000 + 0.1×50 + 0.1×400 = 895；895 ÷ 800 = 1.11875 → 1.1188
        BigDecimal multiplier = ReferenceMultiplierCalculator.multiplier(prices, profile);
        assertThat(multiplier).isEqualByComparingTo("1.1188");
        assertThat(multiplier.toPlainString()).isEqualTo("1.1188");
    }

    @Test
    void zeroDimensionPricesParticipateAsZero() {
        DimensionPrices prices = new DimensionPrices(
                new BigDecimal("500"), new BigDecimal("2000"), BigDecimal.ZERO, BigDecimal.ZERO);
        UsageProfile profile = UsageProfile.of(
                new BigDecimal("0.4"), new BigDecimal("0.4"),
                new BigDecimal("0.1"), new BigDecimal("0.1"));
        // 0.4×500 + 0.4×2000 + 0.1×0 + 0.1×0 = 1000；1000 ÷ 800 = 1.25
        assertThat(ReferenceMultiplierCalculator.multiplier(prices, profile))
                .isEqualByComparingTo("1.25");
    }

    @Test
    void nullBasePricesOrProfileYieldNullAndZeroCompositeYieldsZero() {
        DimensionPrices prices = new DimensionPrices(
                BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO);
        assertThat(ReferenceMultiplierCalculator.multiplier(null, UsageProfile.DEFAULT_SEED)).isNull();
        assertThat(ReferenceMultiplierCalculator.multiplier(prices, null)).isNull();
        BigDecimal zero = ReferenceMultiplierCalculator.multiplier(prices, UsageProfile.DEFAULT_SEED);
        assertThat(zero).isEqualByComparingTo("0");
        assertThat(zero.toPlainString()).isEqualTo("0");
    }
}
