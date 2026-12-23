package com.uwork.server.commerce.pricing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.commerce.model.ModelClassification;
import com.uwork.server.commerce.model.ModelClassificationPort;
import com.uwork.server.commerce.model.ModelKind;
import com.uwork.server.commerce.model.PricingScheme;
import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.DimensionInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TimeBandInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TierInput;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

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
    void inputOnlyModelPublishNormalizesNonApplicableDimensionsToDeclaredFree() {
        PriceModelRepository repository = mock(PriceModelRepository.class);
        ModelClassificationPort classification = mock(ModelClassificationPort.class);
        when(classification.classify("dashscope/emb"))
                .thenReturn(new ModelClassification(ModelKind.EMBEDDING, PricingScheme.INPUT_TOKEN_ONLY));
        when(repository.nextSharedRateVersion("dashscope/emb")).thenReturn(1);
        ProviderPriceAdminService service = new ProviderPriceAdminService(repository, classification);
        // 非适用维度缺省（null）→ 服务端归一 declared_free
        ProviderPriceInput input = new ProviderPriceInput("CNY", "每百万tokens",
                priced("0.8"), null, null, null, null, List.of(), List.of());

        ProviderPriceVersionDO row = service.publish("dashscope/emb", input);

        assertThat(row.inputUncachedState()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(row.inputUncachedPrice()).isEqualByComparingTo("0.8");
        assertThat(row.cacheReadState()).isEqualTo(PriceDimensionState.DECLARED_FREE);
        assertThat(row.cacheReadPrice()).isNull();
        assertThat(row.cacheWriteState()).isEqualTo(PriceDimensionState.DECLARED_FREE);
        assertThat(row.outputState()).isEqualTo(PriceDimensionState.DECLARED_FREE);
        assertThat(row.thinkingOutputPrice()).isNull();
        ArgumentCaptor<ProviderPriceVersionDO> captor = ArgumentCaptor.forClass(ProviderPriceVersionDO.class);
        verify(repository).insertProviderPrice(captor.capture());
        assertThat(captor.getValue().cacheReadState()).isEqualTo(PriceDimensionState.DECLARED_FREE);
    }

    @Test
    void inputOnlyModelRejectsCacheOutputThinkingTiersAndTimeBands() {
        PriceModelRepository repository = mock(PriceModelRepository.class);
        ModelClassificationPort classification = mock(ModelClassificationPort.class);
        when(classification.classify("dashscope/emb"))
                .thenReturn(new ModelClassification(ModelKind.EMBEDDING, PricingScheme.INPUT_TOKEN_ONLY));
        ProviderPriceAdminService service = new ProviderPriceAdminService(repository, classification);
        DimensionInput declaredFree = new DimensionInput(PriceDimensionState.DECLARED_FREE, null);
        List<ProviderPriceInput> invalid = List.of(
                new ProviderPriceInput("CNY", "每百万tokens", priced("1"), priced("0.1"), declaredFree,
                        declaredFree, null, List.of(), List.of()),
                new ProviderPriceInput("CNY", "每百万tokens", priced("1"), declaredFree, declaredFree,
                        priced("1"), null, List.of(), List.of()),
                new ProviderPriceInput("CNY", "每百万tokens", priced("1"), declaredFree, declaredFree,
                        declaredFree, new BigDecimal("2"), List.of(), List.of()),
                new ProviderPriceInput("CNY", "每百万tokens", priced("1"), declaredFree, declaredFree,
                        declaredFree, null,
                        List.of(new TierInput(1000, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE)),
                        List.of()),
                new ProviderPriceInput("CNY", "每百万tokens", priced("1"), declaredFree, declaredFree,
                        declaredFree, null, List.of(),
                        List.of(new TimeBandInput("peak", LocalTime.of(9, 0), LocalTime.of(18, 0), List.of(1),
                                BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE))));
        for (ProviderPriceInput input : invalid) {
            assertThatThrownBy(() -> service.publish("dashscope/emb", input))
                    .isInstanceOfSatisfying(ApiException.class,
                            e -> assertThat(e.code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED));
        }
        // 已声明 declared_free 且无单价是合法输入
        assertThatCode(() -> service.publish("dashscope/emb", new ProviderPriceInput(
                "CNY", "每百万tokens", priced("1"), declaredFree, declaredFree, declaredFree,
                null, List.of(), List.of()))).doesNotThrowAnyException();
        verify(repository, org.mockito.Mockito.atLeastOnce()).insertProviderPrice(any());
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
