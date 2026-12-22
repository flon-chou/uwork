package com.uwork.server.commerce.pricing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.DimensionInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TimeBandInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TierInput;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 供应商原价版本录入校验（纯校验，不触库）：三态与 0、币种/单位、思考模式输出价、阶梯、忙闲时段。 */
class ProviderPriceAdminServiceTest {

    private static DimensionInput priced(String price) {
        return new DimensionInput(PriceDimensionState.PRICED, new BigDecimal(price));
    }

    private static ProviderPriceInput input(DimensionInput input, DimensionInput cacheRead, DimensionInput cacheWrite,
            DimensionInput output, List<TierInput> tiers, List<TimeBandInput> bands) {
        return new ProviderPriceInput("USD", "每百万tokens", input, cacheRead, cacheWrite, output,
                new BigDecimal("9"), tiers, bands);
    }

    private static ProviderPriceInput valid() {
        return input(priced("0"), new DimensionInput(PriceDimensionState.MISSING, null),
                new DimensionInput(PriceDimensionState.DECLARED_FREE, null), priced("6"), List.of(), List.of());
    }

    @Test
    void acceptsTriStateIncludingExplicitZeroFreeAndDeclaredFree() {
        assertThatCode(() -> ProviderPriceAdminService.validate("m1", valid())).doesNotThrowAnyException();
        // 四个维度均 missing / declared_free 也合法（缺失维度告警由后续就绪判定）
        ProviderPriceInput allMissing = input(new DimensionInput(PriceDimensionState.MISSING, null),
                new DimensionInput(PriceDimensionState.MISSING, null),
                new DimensionInput(PriceDimensionState.DECLARED_FREE, null),
                new DimensionInput(PriceDimensionState.DECLARED_FREE, null), List.of(), List.of());
        assertThatCode(() -> ProviderPriceAdminService.validate("m1", allMissing)).doesNotThrowAnyException();
    }

    @Test
    void pricedRequiresNonNegativePriceAndMissingCannotCarryPrice() {
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1",
                input(new DimensionInput(PriceDimensionState.PRICED, null), priced("1"), priced("1"), priced("1"),
                        List.of(), List.of())))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("有价维度");
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1",
                input(priced("-1"), priced("1"), priced("1"), priced("1"), List.of(), List.of())))
                .isInstanceOf(IllegalArgumentException.class);
        // 未提供与显式不收费不得附带单价（不得把未提供当 0 或免费）
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1",
                input(new DimensionInput(PriceDimensionState.MISSING, BigDecimal.ZERO), priced("1"), priced("1"),
                        priced("1"), List.of(), List.of())))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("不得提供单价");
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1",
                input(priced("1"), new DimensionInput(PriceDimensionState.DECLARED_FREE, BigDecimal.ZERO),
                        priced("1"), priced("1"), List.of(), List.of())))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void validatesCurrencyUnitThinkingPriceTiersAndTimeBands() {
        ProviderPriceInput badCurrency = new ProviderPriceInput("CN", "每百万tokens", priced("1"), priced("1"),
                priced("1"), priced("1"), null, List.of(), List.of());
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1", badCurrency))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("currency");
        ProviderPriceInput badUnit = new ProviderPriceInput("USD", " ", priced("1"), priced("1"), priced("1"),
                priced("1"), null, List.of(), List.of());
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1", badUnit))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED);
                    assertThat(e.getMessage()).contains("price_unit");
                });
        // 受控单位：仅受理 每百万tokens，其它单位拒绝并带 GATEWAY_PARAM_REJECTED
        ProviderPriceInput unsupportedUnit = new ProviderPriceInput("USD", "每千tokens", priced("1"), priced("1"),
                priced("1"), priced("1"), null, List.of(), List.of());
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1", unsupportedUnit))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED);
                    assertThat(e.getMessage()).contains("每百万tokens");
                });
        ProviderPriceInput negativeThinking = new ProviderPriceInput("USD", "每百万tokens", priced("1"), priced("1"),
                priced("1"), priced("1"), new BigDecimal("-1"), List.of(), List.of());
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1", negativeThinking))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("思考模式输出价");
        // 阶梯重复/非正上限/负价拒绝
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1",
                input(priced("1"), priced("1"), priced("1"), priced("1"),
                        List.of(new TierInput(1000, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE),
                                new TierInput(1000, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE)),
                        List.of())))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("不得重复");
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1",
                input(priced("1"), priced("1"), priced("1"), priced("1"),
                        List.of(new TierInput(0, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE)),
                        List.of())))
                .isInstanceOf(IllegalArgumentException.class);
        // 忙闲时段重叠（跨零点展平后与其他时段相交）拒绝
        TimeBandInput night = new TimeBandInput("idle", LocalTime.of(22, 0), LocalTime.of(6, 0), List.of(1),
                BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE);
        TimeBandInput early = new TimeBandInput("peak", LocalTime.of(5, 0), LocalTime.of(8, 0), List.of(1),
                BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE);
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1",
                input(priced("1"), priced("1"), priced("1"), priced("1"), List.of(), List.of(night, early))))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("重叠");
        // 不重叠时段合法
        TimeBandInput day = new TimeBandInput("peak", LocalTime.of(9, 0), LocalTime.of(18, 0), List.of(1),
                BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE);
        assertThatCode(() -> ProviderPriceAdminService.validate("m1",
                input(priced("1"), priced("1"), priced("1"), priced("1"), List.of(), List.of(night, day))))
                .doesNotThrowAnyException();
        // 时段起止相同不按全天处理：校验拒绝
        TimeBandInput equal = new TimeBandInput("all", LocalTime.of(9, 0), LocalTime.of(9, 0), List.of(),
                BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE);
        assertThatThrownBy(() -> ProviderPriceAdminService.validate("m1",
                input(priced("1"), priced("1"), priced("1"), priced("1"), List.of(), List.of(equal))))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("起止不能相同");
    }
}
