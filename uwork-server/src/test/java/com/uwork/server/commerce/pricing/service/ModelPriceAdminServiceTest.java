package com.uwork.server.commerce.pricing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.commerce.pricing.dao.ExchangeRatioRepository;
import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.common.ModelDescriptorPort;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

/** 平台价发布：历史 NULL 形态原价版本不得进入生效价格对，显式形态不一致仍拒绝。 */
class ModelPriceAdminServiceTest {

    private final PriceModelRepository repository = mock(PriceModelRepository.class);
    private final ExchangeRatioRepository exchangeRatios = mock(ExchangeRatioRepository.class);
    private final ModelDescriptorPort descriptors = mock(ModelDescriptorPort.class);
    private final ModelPriceAdminService service =
            new ModelPriceAdminService(repository, exchangeRatios, descriptors);

    private static ProviderPriceVersionDO legacyProvider() {
        return new ProviderPriceVersionDO("pv1", "m", 1, "CNY", "每百万tokens", BillingProfile.UNKNOWN,
                PriceDimensionState.PRICED, new BigDecimal("13"),
                PriceDimensionState.PRICED, new BigDecimal("1.3"),
                PriceDimensionState.PRICED, new BigDecimal("26"),
                PriceDimensionState.PRICED, new BigDecimal("68"), null);
    }

    @Test
    void publishCopiesLegacyProviderPriceIntoNewVersionWithCurrentProfile() {
        when(descriptors.billingProfileOf("m")).thenReturn(BillingProfile.CHAT_TOKEN);
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.of(legacyProvider()));
        when(repository.findModelPrice("m", 1)).thenReturn(Optional.empty());
        when(repository.nextSharedRateVersion("m")).thenReturn(2);
        when(repository.findTiers(eq("m"), eq(1))).thenReturn(List.of());
        when(repository.findTimeBands(eq("m"), eq(1))).thenReturn(List.of());
        when(repository.findMaxModelPriceEffectiveFrom("m")).thenReturn(Optional.empty());
        Instant now = Instant.parse("2026-12-26T12:00:00Z");

        ModelPriceVersionDO published = service.publishWithRatio("m", new BigDecimal("1.1"),
                new BigDecimal("100"), BigDecimal.ZERO, now);

        ArgumentCaptor<ProviderPriceVersionDO> providerCaptor = ArgumentCaptor.forClass(ProviderPriceVersionDO.class);
        ArgumentCaptor<ModelPriceVersionDO> priceCaptor = ArgumentCaptor.forClass(ModelPriceVersionDO.class);
        InOrder order = inOrder(repository);
        order.verify(repository).insertProviderPrice(providerCaptor.capture());
        order.verify(repository).insertModelPrice(priceCaptor.capture());
        assertThat(providerCaptor.getValue().rateVersion()).isEqualTo(2);
        assertThat(providerCaptor.getValue().billingProfile()).isEqualTo(BillingProfile.CHAT_TOKEN);
        assertThat(providerCaptor.getValue().inputUncachedPrice()).isEqualByComparingTo("13");
        assertThat(providerCaptor.getValue().outputPrice()).isEqualByComparingTo("68");
        assertThat(published.rateVersion()).isEqualTo(2);
        assertThat(published.billingProfile()).isEqualTo(BillingProfile.CHAT_TOKEN);
        assertThat(published.inputUncachedCreditsPerMtok()).isEqualByComparingTo("1430.000000");
        assertThat(priceCaptor.getValue().rateVersion()).isEqualTo(2);
        assertThat(priceCaptor.getValue().billingProfile()).isEqualTo(BillingProfile.CHAT_TOKEN);
    }

    @Test
    void publishStillRejectsExplicitProviderProfileMismatch() {
        when(descriptors.billingProfileOf("m")).thenReturn(BillingProfile.CHAT_TOKEN);
        ProviderPriceVersionDO mismatched = new ProviderPriceVersionDO(
                "pv1", "m", 1, "CNY", "每百万tokens", BillingProfile.RERANK_INPUT,
                PriceDimensionState.PRICED, BigDecimal.ONE,
                PriceDimensionState.NOT_APPLICABLE, null,
                PriceDimensionState.NOT_APPLICABLE, null,
                PriceDimensionState.NOT_APPLICABLE, null, null);
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.of(mismatched));

        assertThatThrownBy(() -> service.publishWithRatio("m", BigDecimal.ONE,
                BigDecimal.valueOf(100), BigDecimal.ZERO, Instant.parse("2026-12-26T12:00:00Z")))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.MODEL_NOT_READY);
                    assertThat(e.getMessage()).contains("重新发布原价");
                });
        verify(repository, never()).insertProviderPrice(any());
        verify(repository, never()).insertModelPrice(any());
    }
}
