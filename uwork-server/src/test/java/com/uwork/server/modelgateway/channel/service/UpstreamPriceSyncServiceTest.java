package com.uwork.server.modelgateway.channel.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.commerce.pricing.dao.ExchangeRatioRepository;
import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.model.ExchangeRatioDO;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.ModelPriceAdminService;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.commerce.pricing.service.ProviderPriceAdminService;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.modelgateway.adapter.model.DescriptorSource;
import com.uwork.server.modelgateway.adapter.model.ModelDescriptor;
import com.uwork.server.common.ModelPurpose;
import com.uwork.server.modelgateway.adapter.service.ModelDescriptorResolver;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 上游原价同步：添加自动发布、差异合并保留运营维护维度、确认生成新原价版本。 */
class UpstreamPriceSyncServiceTest {

    private final ObjectMapper json = new ObjectMapper();
    private final PriceModelRepository repository = mock(PriceModelRepository.class);
    private final ExchangeRatioRepository exchangeRatios = mock(ExchangeRatioRepository.class);
    private final ProviderPriceAdminService providerPrices = mock(ProviderPriceAdminService.class);
    private final PriceModelQueryService priceQuery = mock(PriceModelQueryService.class);
    private final ModelPriceAdminService modelPrices = mock(ModelPriceAdminService.class);
    private final ModelDescriptorResolver descriptors = mock(ModelDescriptorResolver.class);
    private final AuditPort audit = mock(AuditPort.class);
    private final UpstreamPriceSyncService service = createService();

    private UpstreamPriceSyncService createService() {
        when(descriptors.resolve(org.mockito.ArgumentMatchers.anyString())).thenReturn(new ModelDescriptor(
                "m", "m", ModelPurpose.CHAT, BillingProfile.CHAT_TOKEN, List.of(), List.of(), null, null,
                java.util.Map.of(), DescriptorSource.REGISTRY));
        return new UpstreamPriceSyncService(repository, exchangeRatios, providerPrices, priceQuery,
                modelPrices, ClockHolder.system(), json, new DashScopePriceAdapter(), descriptors, audit);
    }

    private static final String RAW_10_30 = """
            [{"range_name":"Default","prices":[
              {"type":"input_token","price":"10","price_unit":"每百万tokens","time_band":"standard"},
              {"type":"output_token","price":"30","price_unit":"每百万tokens","time_band":"standard"},
              {"type":"input_token_cache","price":"0.5","price_unit":"每百万tokens","time_band":"standard"},
              {"type":"input_token_cache_creation_5m","price":"12.5","price_unit":"每百万tokens","time_band":"standard"},
              {"type":"input_token_cache_creation_1h","price":"20","price_unit":"每百万tokens","time_band":"standard"}
            ]}]""";
    private static final String RAW_12_36 = """
            [{"range_name":"Default","prices":[
              {"type":"input_token","price":"12","price_unit":"每百万tokens","time_band":"standard"},
              {"type":"output_token","price":"36","price_unit":"每百万tokens","time_band":"standard"},
              {"type":"input_token_cache","price":"0.6","price_unit":"每百万tokens","time_band":"standard"},
              {"type":"input_token_cache_creation_5m","price":"15","price_unit":"每百万tokens","time_band":"standard"},
              {"type":"input_token_cache_creation_1h","price":"24","price_unit":"每百万tokens","time_band":"standard"}
            ]}]""";

    @Test
    void publishFromSnapshotCreatesProviderPriceOnlyWhenAbsent() throws Exception {
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.empty());
        assertThat(service.publishFromSnapshot("m", json.readTree(RAW_10_30))).isTrue();

        ArgumentCaptor<ProviderPriceInput> captor = ArgumentCaptor.forClass(ProviderPriceInput.class);
        verify(providerPrices).publish(eq("m"), captor.capture());
        assertThat(captor.getValue().cacheWrite().price()).isEqualByComparingTo("20");

        ProviderPriceVersionDO existing = version("99", "30", "0.5", "20");
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.of(existing));
        assertThat(service.publishFromSnapshot("m", json.readTree(RAW_12_36))).isFalse();
        // 已有原价版本时不再覆盖发布（总计仅首次 1 次）
        verify(providerPrices, times(1)).publish(eq("m"), any());
    }

    @Test
    void changeWithoutCurrentPricePublishesMappedInputSummary() throws Exception {
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.empty());
        var change = service.change("m", json.readTree("null"), json.readTree(RAW_10_30)).orElseThrow();
        assertThat(change.changed()).isTrue();
        assertThat(change.operatorMaintained()).isFalse();
        assertThat(change.before().isNull()).isTrue();
        assertThat(change.after().path("input_uncached").path("price").asText()).isEqualTo("10");
        assertThat(change.after().path("cache_write").path("price").asText()).isEqualTo("20");
        assertThat(change.after().path("output").path("price").asText()).isEqualTo("30");
    }

    @Test
    void changeKeepsOperatorMaintainedDimensionAndAppliesOtherUpstreamChanges() throws Exception {
        ProviderPriceVersionDO current = version("99", "30", "0.5", "20");
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.of(current));
        when(repository.findTiers(eq("m"), any(Integer.class))).thenReturn(List.of());
        when(repository.findTimeBands(eq("m"), any(Integer.class))).thenReturn(List.of());

        // 最近一次上游映射为 10/30/0.5/20；当前输入价被运营改为 99，其余未动 → 新上游 12/36/0.6/24 只应用未改动维度
        var change = service.change("m", json.readTree(RAW_10_30), json.readTree(RAW_12_36)).orElseThrow();
        assertThat(change.changed()).isTrue();
        assertThat(change.operatorMaintained()).isTrue();
        JsonNode after = change.after();
        assertThat(after.path("input_uncached").path("price").asText()).isEqualTo("99");
        assertThat(after.path("output").path("price").asText()).isEqualTo("36");
        assertThat(after.path("cache_read").path("price").asText()).isEqualTo("0.6");
        assertThat(after.path("cache_write").path("price").asText()).isEqualTo("24");

        service.publishConfirmed("m", json.readTree(RAW_10_30), json.readTree(RAW_12_36));
        ArgumentCaptor<ProviderPriceInput> captor = ArgumentCaptor.forClass(ProviderPriceInput.class);
        verify(providerPrices).publish(eq("m"), captor.capture());
        assertThat(captor.getValue().inputUncached().price()).isEqualByComparingTo("99");
        assertThat(captor.getValue().output().price()).isEqualByComparingTo("36");
    }

    @Test
    void publishConfirmedUsesCurrentPlatformRatioAndRejectsWholeConfirmWhenUnset() throws Exception {
        ProviderPriceVersionDO current = version("10", "30", "0.5", "20");
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.of(current));
        when(repository.findTiers(eq("m"), any(Integer.class))).thenReturn(List.of());
        when(repository.findTimeBands(eq("m"), any(Integer.class))).thenReturn(List.of());
        ModelPriceVersionDO platform = new ModelPriceVersionDO("mp-1", "m", 1, new BigDecimal("2"),
                new BigDecimal("500"), null, null, null, null, null, new BigDecimal("0.1"),
                Instant.parse("2026-01-01T00:00:00Z"), null);
        when(priceQuery.findLatestModelPrice("m")).thenReturn(Optional.of(platform));

        when(exchangeRatios.findLatest()).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.publishConfirmed(
                "m", json.readTree(RAW_10_30), json.readTree(RAW_12_36)))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.code()).isEqualTo(ApiError.EXCHANGE_RATIO_UNSET));
        verify(providerPrices, never()).publish(eq("m"), any());

        when(exchangeRatios.findLatest()).thenReturn(Optional.of(new ExchangeRatioDO(
                1, new BigDecimal("1000"), "it", Instant.now())));
        when(repository.findMaxModelPriceEffectiveFrom("m")).thenReturn(Optional.empty());
        service.publishConfirmed("m", json.readTree(RAW_10_30), json.readTree(RAW_12_36));
        verify(providerPrices).publish(eq("m"), any());
        verify(modelPrices).publishWithRatio(eq("m"), eq(new BigDecimal("2")),
                eq(new BigDecimal("1000")), eq(new BigDecimal("0.1")), any(Instant.class));
    }

    @Test
    void changeReportsNoDifferenceWhenMappedPriceMatchesCurrent() throws Exception {
        ProviderPriceVersionDO current = version("10", "30", "0.5", "20");
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.of(current));
        when(repository.findTiers(eq("m"), any(Integer.class))).thenReturn(List.of());
        when(repository.findTimeBands(eq("m"), any(Integer.class))).thenReturn(List.of());
        var change = service.change("m", json.readTree(RAW_10_30), json.readTree(RAW_10_30)).orElseThrow();
        assertThat(change.changed()).isFalse();
        assertThat(change.operatorMaintained()).isFalse();
    }

    @Test
    void changeFlagsLegacyProviderPriceWithoutBillingProfileForRepublish() throws Exception {
        ProviderPriceVersionDO legacy = new ProviderPriceVersionDO("pp1", "m", 1, "CNY", "每百万tokens",
                BillingProfile.UNKNOWN,
                PriceDimensionState.PRICED, new BigDecimal("10"),
                PriceDimensionState.PRICED, new BigDecimal("0.5"),
                PriceDimensionState.PRICED, new BigDecimal("20"),
                PriceDimensionState.PRICED, new BigDecimal("30"), null);
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.of(legacy));
        when(repository.findTiers(eq("m"), any(Integer.class))).thenReturn(List.of());
        when(repository.findTimeBands(eq("m"), any(Integer.class))).thenReturn(List.of());

        var changeOpt = service.change("m", json.readTree(RAW_10_30), json.readTree(RAW_10_30));
        assertThat(changeOpt).isPresent();
        var change = changeOpt.get();
        assertThat(change.changed()).isTrue();
        assertThat(change.operatorMaintained()).isFalse();
        assertThat(change.before().path("billing_profile").asText()).isEqualTo("unknown");
        assertThat(change.after().path("billing_profile").asText()).isEqualTo("chat_token");
        assertThat(change.before().path("input_uncached").path("price").asText()).isEqualTo("10");

        service.publishConfirmed("m", json.readTree(RAW_10_30), json.readTree(RAW_10_30));
        ArgumentCaptor<ProviderPriceInput> captor = ArgumentCaptor.forClass(ProviderPriceInput.class);
        verify(providerPrices).publish(eq("m"), captor.capture());
        assertThat(captor.getValue().billingProfile()).isEqualTo(BillingProfile.CHAT_TOKEN);
    }

    @Test
    void publishConfirmedRepublishesPlatformPriceWithSameCoefficientWhenPresent() throws Exception {
        ProviderPriceVersionDO current = version("10", "30", "0.5", "20");
        when(repository.findLatestProviderPrice("m")).thenReturn(Optional.of(current));
        when(repository.findTiers(eq("m"), any(Integer.class))).thenReturn(List.of());
        when(repository.findTimeBands(eq("m"), any(Integer.class))).thenReturn(List.of());
        Instant oldEffective = Instant.parse("2020-01-01T00:00:00Z");
        ModelPriceVersionDO existingPrice = new ModelPriceVersionDO("mp1", "m", 1,
                new BigDecimal("2"), new BigDecimal("500"),
                new BigDecimal("1"), new BigDecimal("0.1"), new BigDecimal("2"), new BigDecimal("3"),
                null, new BigDecimal("0"), oldEffective, null);
        when(priceQuery.findLatestModelPrice("m")).thenReturn(Optional.of(existingPrice));
        when(repository.findMaxModelPriceEffectiveFrom("m")).thenReturn(Optional.of(oldEffective));
        when(exchangeRatios.findLatest()).thenReturn(Optional.of(new ExchangeRatioDO(
                2, new BigDecimal("1000"), "it", Instant.now())));

        service.publishConfirmed("m", json.readTree(RAW_10_30), json.readTree(RAW_12_36));

        ArgumentCaptor<Instant> effectiveFrom = ArgumentCaptor.forClass(Instant.class);
        // 使用当前平台比例（1000）而非旧版本冻结比例（500），系数与非负最低计费沿用既有平台价版本
        verify(modelPrices).publishWithRatio(eq("m"), eq(new BigDecimal("2")), eq(new BigDecimal("1000")),
                eq(BigDecimal.ZERO), effectiveFrom.capture());
        assertThat(effectiveFrom.getValue()).isAfter(oldEffective);
    }

    @Test
    void changeAcceptsRegisteredChatBatchTypesWithoutPublishingThem() throws Exception {
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"10","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"30","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_batch","price":"5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token_batch","price":"15","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_batch_chat","price":"5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token_batch_chat","price":"15","price_unit":"每百万tokens","time_band":"standard"}
                ]}]""");
        var change = service.change("m", json.readTree("null"), raw).orElseThrow();
        assertThat(change.changed()).isTrue();
        assertThat(change.after().path("input_uncached").path("price").asText()).isEqualTo("10");
        assertThat(change.after().path("output").path("price").asText()).isEqualTo("30");
        assertThat(change.batchUnsupportedTypes()).containsExactly("input_token_batch", "output_token_batch",
                "input_token_batch_chat", "output_token_batch_chat");
        assertThat(change.unsupportedPriceTypes()).containsExactly("input_token_batch", "output_token_batch",
                "input_token_batch_chat", "output_token_batch_chat");
    }

    @Test
    void unknownPriceTypeOnChangeNamesModelInError() throws Exception {
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"10","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"30","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"mystery_token","price":"1","price_unit":"每百万tokens","time_band":"standard"}
                ]}]""");
        assertThatThrownBy(() -> service.change("dashscope/qwen4-max", json.readTree("null"), raw))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED);
                    assertThat(e.getMessage()).contains("dashscope/qwen4-max").contains("mystery_token");
                    assertThat(e.extraProperties()).containsEntry("model_id", "dashscope/qwen4-max");
                    assertThat(e.extraProperties()).containsEntry("unknown_price_types", List.of("mystery_token"));
                });
    }

    private ProviderPriceVersionDO version(String input, String output, String cacheRead, String cacheWrite) {
        return new ProviderPriceVersionDO("pp1", "m", 1, "CNY", "每百万tokens", BillingProfile.CHAT_TOKEN,
                PriceDimensionState.PRICED, new BigDecimal(input),
                PriceDimensionState.PRICED, new BigDecimal(cacheRead),
                PriceDimensionState.PRICED, new BigDecimal(cacheWrite),
                PriceDimensionState.PRICED, new BigDecimal(output), null);
    }
}
