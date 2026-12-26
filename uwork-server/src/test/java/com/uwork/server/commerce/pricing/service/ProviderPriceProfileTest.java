package com.uwork.server.commerce.pricing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.modelgateway.adapter.model.DescriptorSource;
import com.uwork.server.modelgateway.adapter.model.ModelDescriptor;
import com.uwork.server.common.ModelPurpose;
import com.uwork.server.modelgateway.adapter.service.ModelDescriptorResolver;
import com.uwork.server.modelgateway.channel.service.DashScopePriceAdapter;
import com.uwork.server.modelgateway.channel.service.UpstreamPriceSyncService;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.commerce.pricing.dao.ExchangeRatioRepository;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.ObjectMapper;

/** 计价形态价格发布：仅适用维度要求完整，不适用维度写 not_applicable 而非 declared_free，未知 type 不发布。 */
class ProviderPriceProfileTest {

    private final ObjectMapper json = new ObjectMapper();
    private final PriceModelRepository repository = mock(PriceModelRepository.class);
    private final ModelDescriptorResolver descriptors = mock(ModelDescriptorResolver.class);
    private final ProviderPriceAdminService service = new ProviderPriceAdminService(repository, descriptors);

    private static ModelDescriptor descriptor(BillingProfile profile) {
        ModelPurpose purpose = switch (profile) {
            case EMBEDDING_INPUT -> ModelPurpose.EMBEDDING;
            case RERANK_INPUT -> ModelPurpose.RERANK;
            case DECISION_INPUT -> ModelPurpose.DECISION;
            case CHAT_TOKEN -> ModelPurpose.CHAT;
            case UNKNOWN -> ModelPurpose.UNKNOWN;
        };
        return new ModelDescriptor("dashscope/m", "m", purpose, profile, List.of(),
                List.of(), null, null, Map.of(),
                purpose == ModelPurpose.UNKNOWN ? DescriptorSource.UNKNOWN : DescriptorSource.REGISTRY);
    }

    @Test
    void embeddingPublishRequiresOnlyInputAndStoresNotApplicableInsteadOfDeclaredFree() throws Exception {
        when(descriptors.billingProfileOf("dashscope/m")).thenReturn(BillingProfile.EMBEDDING_INPUT);
        when(repository.nextSharedRateVersion("dashscope/m")).thenReturn(1);
        ProviderPriceInput raw = new ProviderPriceInput("CNY", "每百万tokens",
                new ProviderPriceInput.DimensionInput(PriceDimensionState.PRICED, new BigDecimal("0.5")),
                new ProviderPriceInput.DimensionInput(PriceDimensionState.DECLARED_FREE, null),
                new ProviderPriceInput.DimensionInput(PriceDimensionState.DECLARED_FREE, null),
                new ProviderPriceInput.DimensionInput(PriceDimensionState.DECLARED_FREE, null),
                new BigDecimal("9"), List.of(new ProviderPriceInput.TierInput(
                        1000, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE)),
                List.of(), BillingProfile.EMBEDDING_INPUT);

        ProviderPriceVersionDO published = service.publish("dashscope/m", raw);

        assertThat(published.billingProfile()).isEqualTo(BillingProfile.EMBEDDING_INPUT);
        assertThat(published.inputUncachedState()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(published.cacheReadState()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(published.cacheWriteState()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(published.outputState()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(published.cacheReadPrice()).isNull();
        assertThat(published.outputPrice()).isNull();
        assertThat(published.thinkingOutputPrice()).isNull();
        assertThat(PriceModelCalculator.isComplete(published, BillingProfile.EMBEDDING_INPUT)).isTrue();
        assertThat(PriceModelCalculator.isComplete(published, BillingProfile.CHAT_TOKEN)).isFalse();

        ArgumentCaptor<ProviderPriceVersionDO> captor = ArgumentCaptor.forClass(ProviderPriceVersionDO.class);
        verify(repository).insertProviderPrice(captor.capture());
        assertThat(captor.getValue().cacheReadState()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        verify(repository, never()).insertTier(any());
        verify(repository, never()).insertTimeBand(any());
    }

    @Test
    void rerankPublishUsesRerankInputAndRejectsUnknownProfile() throws Exception {
        when(descriptors.billingProfileOf("dashscope/r")).thenReturn(BillingProfile.RERANK_INPUT);
        when(repository.nextSharedRateVersion("dashscope/r")).thenReturn(1);
        ProviderPriceInput mapped = new DashScopePriceAdapter().map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"embedding_token","price":"0.6","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """), BillingProfile.RERANK_INPUT).orElseThrow();
        ProviderPriceVersionDO published = service.publish("dashscope/r", mapped);
        assertThat(published.billingProfile()).isEqualTo(BillingProfile.RERANK_INPUT);
        assertThat(published.outputState()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(PriceModelCalculator.isComplete(published, BillingProfile.RERANK_INPUT)).isTrue();

        org.mockito.Mockito.clearInvocations(repository);
        when(descriptors.billingProfileOf("dashscope/unknown")).thenReturn(BillingProfile.UNKNOWN);
        assertThatThrownBy(() -> service.publish("dashscope/unknown", mapped))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.code()).isEqualTo(ApiError.MODEL_NOT_READY));
        verify(repository, never()).insertProviderPrice(any());
    }

    @Test
    void decisionPublishAcceptsInputOnlyFromInputToken() throws Exception {
        when(descriptors.billingProfileOf("dashscope/decision-model")).thenReturn(BillingProfile.DECISION_INPUT);
        when(repository.nextSharedRateVersion("dashscope/decision-model")).thenReturn(1);
        ProviderPriceInput mapped = new DashScopePriceAdapter().map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"0.3","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """), BillingProfile.DECISION_INPUT).orElseThrow();
        ProviderPriceVersionDO published = service.publish("dashscope/decision-model", mapped);
        assertThat(published.billingProfile()).isEqualTo(BillingProfile.DECISION_INPUT);
        assertThat(published.inputUncachedState()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(published.inputUncachedPrice()).isEqualByComparingTo("0.3");
        assertThat(published.cacheReadState()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(published.cacheWriteState()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(published.outputState()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(published.outputPrice()).isNull();
        assertThat(PriceModelCalculator.isComplete(published, BillingProfile.DECISION_INPUT)).isTrue();
        assertThat(PriceModelCalculator.isComplete(published, BillingProfile.CHAT_TOKEN)).isFalse();
    }

    @Test
    void unknownPriceTypeDoesNotPublishProviderPrice() throws Exception {
        ProviderPriceAdminService providerPrices = mock(ProviderPriceAdminService.class);
        PriceModelQueryService priceQuery = mock(PriceModelQueryService.class);
        ModelPriceAdminService modelPrices = mock(ModelPriceAdminService.class);
        when(descriptors.resolve(anyString())).thenReturn(descriptor(BillingProfile.EMBEDDING_INPUT));
        UpstreamPriceSyncService sync = new UpstreamPriceSyncService(
                repository, mock(ExchangeRatioRepository.class), providerPrices, priceQuery, modelPrices,
                ClockHolder.system(), json, new DashScopePriceAdapter(), descriptors, mock(AuditPort.class));
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"embedding_token","price":"0.5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"unknown_token","price":"1","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """);
        assertThatThrownBy(() -> sync.publishFromSnapshot("dashscope/m", raw))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.getMessage()).contains("unknown_token");
                    assertThat(e.code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED);
                });
        verify(providerPrices, never()).publish(anyString(), any());
    }

    @Test
    void batchTypeIsReportedAndRealtimeInputStillPublishes() throws Exception {
        ProviderPriceAdminService providerPrices = mock(ProviderPriceAdminService.class);
        when(descriptors.resolve("dashscope/emb")).thenReturn(descriptor(BillingProfile.EMBEDDING_INPUT));
        when(repository.findLatestProviderPrice("dashscope/emb")).thenReturn(Optional.empty());
        AuditPort audit = mock(AuditPort.class);
        UpstreamPriceSyncService sync = new UpstreamPriceSyncService(
                repository, mock(ExchangeRatioRepository.class), providerPrices,
                mock(PriceModelQueryService.class), mock(ModelPriceAdminService.class),
                ClockHolder.system(), json, new DashScopePriceAdapter(), descriptors, audit);
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"embedding_token","price":"0.5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"embedding_token_batch","price":"0.25","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """);
        assertThat(sync.publishFromSnapshot("dashscope/emb", raw)).isTrue();
        ArgumentCaptor<ProviderPriceInput> captor = ArgumentCaptor.forClass(ProviderPriceInput.class);
        verify(providerPrices).publish(anyString(), captor.capture());
        assertThat(captor.getValue().billingProfile()).isEqualTo(BillingProfile.EMBEDDING_INPUT);
        assertThat(captor.getValue().cacheRead().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        verify(audit).write(anyString(), anyString(), anyString(), any(), any());
    }
}
