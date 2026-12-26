package adapter.service;

import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.common.ModelPurpose;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

class ModelCatalogServiceTest {
    private final ObjectMapper mapper = new ObjectMapper();

    private static ChannelDO channel(String provider, String catalogJson) {
        return new ChannelDO("ch1", "测试渠道", provider, null, null,
                "cipher".getBytes(StandardCharsets.UTF_8), catalogJson, "active", null, null, null, null, null);
    }

    private ModelCatalogService service(OverlayRepository overlays, ChannelRepository channels,
            PriceModelQueryService prices, ModelSyncRepository snapshots) {
        return new ModelCatalogService(mapper, overlays, channels, prices, snapshots,
                mock(com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository.class), ClockHolder.system());
    }

    @Test
    void deployedRegisteredChatModelWithoutPriceIsMissingPrice() {
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ChannelDO channel = channel("dashscope",
                "[{\"model_id\":\"dashscope/qwen4-max\",\"upstream_model_id\":\"qwen4-max\"}]");
        when(overlays.list()).thenReturn(List.of(new OverlayDO("dashscope/qwen4-max", true, "medium", null, null)));
        when(channels.list()).thenReturn(List.of(channel));
        when(prices.listModelIds()).thenReturn(List.of("dashscope/qwen4-max"));
        when(prices.findEffectiveModelPrice(anyString(), any())).thenReturn(Optional.empty());
        when(prices.findLatestProviderPrice(anyString())).thenReturn(Optional.empty());

        ModelCatalogService.ModelSnapshot snapshot = service(overlays, channels, prices, mock(ModelSyncRepository.class))
                .snapshots().getFirst();
        assertThat(snapshot.modelId()).isEqualTo("dashscope/qwen4-max");
        assertThat(snapshot.state()).isEqualTo("missing_price");
        assertThat(snapshot.descriptor().purpose()).isEqualTo(ModelPurpose.CHAT);
    }

    @Test
    void historicalPriceVersionWithoutBillingProfileIsProfileMismatchNotPriceIncomplete() {
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ChannelDO channel = channel("dashscope",
                "[{\"model_id\":\"dashscope/qwen4-max\",\"upstream_model_id\":\"qwen4-max\"}]");
        OverlayDO overlay = new OverlayDO("dashscope/qwen4-max", true, "medium", null, null);
        when(overlays.list()).thenReturn(List.of(overlay));
        when(overlays.find("dashscope/qwen4-max")).thenReturn(Optional.of(overlay));
        when(channels.list()).thenReturn(List.of(channel));
        // V33 前历史价格版本：billing_profile 为空（UNKNOWN），四维原价齐全也不得用于新调用
        ModelPriceVersionDO platform = new ModelPriceVersionDO(
                "price-1", "dashscope/qwen4-max", 1, BigDecimal.ONE, BigDecimal.valueOf(100),
                BigDecimal.TEN, BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.TEN, null,
                BigDecimal.ZERO, Instant.parse("2026-01-01T00:00:00Z"), null);
        ProviderPriceVersionDO provider = new ProviderPriceVersionDO(
                "prov-1", "dashscope/qwen4-max", 1, "CNY", "每百万tokens", BillingProfile.UNKNOWN,
                PriceDimensionState.PRICED, BigDecimal.ONE,
                PriceDimensionState.PRICED, BigDecimal.ZERO,
                PriceDimensionState.PRICED, BigDecimal.ZERO,
                PriceDimensionState.PRICED, BigDecimal.TEN, null);
        when(prices.findEffectiveModelPrice(anyString(), any())).thenReturn(Optional.of(platform));
        when(prices.findLatestProviderPrice(anyString())).thenReturn(Optional.of(provider));
        when(prices.effectiveAt(anyString(), any()))
                .thenReturn(Optional.of(new PriceModelQueryService.EffectivePrice(
                        platform, provider, List.of(), List.of())));
        ModelCatalogService service = service(overlays, channels, prices, mock(ModelSyncRepository.class));

        ModelCatalogService.ModelSnapshot view = service.snapshots().getFirst();
        assertThat(view.state()).isEqualTo("price_profile_mismatch");
        assertThat(view.defaultState()).isEqualTo("price_profile_mismatch");
        assertThat(view.reason()).contains("历史版本须按当前描述重新发布");
        assertThatThrownBy(() -> service.requireDefaultReady("dashscope/qwen4-max",
                ModelPurpose.CHAT, BillingProfile.CHAT_TOKEN))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo("MODEL_NOT_READY");
                    assertThat(e.extraProperties().get("model_state")).isEqualTo("price_profile_mismatch");
                });
    }

    @Test
    void providerPriceWithMissingOrMismatchedBillingProfileIsProfileMismatch() {
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ChannelDO channel = channel("dashscope",
                "[{\"model_id\":\"dashscope/qwen4-max\",\"upstream_model_id\":\"qwen4-max\"}]");
        OverlayDO overlay = new OverlayDO("dashscope/qwen4-max", true, "medium", null, null);
        when(overlays.list()).thenReturn(List.of(overlay));
        when(overlays.find("dashscope/qwen4-max")).thenReturn(Optional.of(overlay));
        when(channels.list()).thenReturn(List.of(channel));
        ModelPriceVersionDO platform = new ModelPriceVersionDO(
                "price-1", "dashscope/qwen4-max", 1, BillingProfile.CHAT_TOKEN,
                BigDecimal.ONE, BigDecimal.valueOf(100),
                BigDecimal.TEN, BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.TEN, null,
                BigDecimal.ZERO, Instant.parse("2026-01-01T00:00:00Z"), null);
        for (BillingProfile providerProfile : List.of(BillingProfile.UNKNOWN, BillingProfile.RERANK_INPUT)) {
            ProviderPriceVersionDO provider = new ProviderPriceVersionDO(
                    "prov-1", "dashscope/qwen4-max", 1, "CNY", "每百万tokens", providerProfile,
                    PriceDimensionState.PRICED, BigDecimal.ONE,
                    PriceDimensionState.PRICED, BigDecimal.ZERO,
                    PriceDimensionState.PRICED, BigDecimal.ZERO,
                    PriceDimensionState.PRICED, BigDecimal.TEN, null);
            when(prices.findEffectiveModelPrice(anyString(), any())).thenReturn(Optional.of(platform));
            when(prices.findLatestProviderPrice(anyString())).thenReturn(Optional.of(provider));
            when(prices.effectiveAt(anyString(), any()))
                    .thenReturn(Optional.of(new PriceModelQueryService.EffectivePrice(
                            platform, provider, List.of(), List.of())));
            ModelCatalogService service = service(overlays, channels, prices, mock(ModelSyncRepository.class));

            ModelCatalogService.ModelSnapshot view = service.snapshots().getFirst();
            assertThat(view.state()).isEqualTo("price_profile_mismatch");
            assertThat(view.defaultState()).isEqualTo("price_profile_mismatch");
            assertThat(view.reason()).contains("重新发布原价");
            assertThatThrownBy(() -> service.requireReady("dashscope/qwen4-max"))
                    .isInstanceOfSatisfying(ApiException.class, e -> {
                        assertThat(e.code()).isEqualTo("MODEL_NOT_READY");
                        assertThat(e.extraProperties().get("model_state")).isEqualTo("price_profile_mismatch");
                    });
        }
    }

    @Test
    void embeddingModelWithRegistryDefaultDimensionIsReadyWithoutOverride() {
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = channel("dashscope",
                "[{\"model_id\":\"dashscope/text-embedding-v4\",\"upstream_model_id\":\"text-embedding-v4\"}]");
        when(overlays.list()).thenReturn(List.of());
        when(channels.list()).thenReturn(List.of(channel));
        stubCompletePrice(prices, "dashscope/text-embedding-v4", BillingProfile.EMBEDDING_INPUT);
        ObjectNode source = (ObjectNode) mapper.readTree(
                "{\"operator_overrides\":{},\"embedding_dimensions\":null,\"capabilities_raw\":[\"TR\"],"
                        + "\"capabilities_norm\":[\"embedding\"]}");
        when(snapshots.findAll()).thenReturn(Map.of("dashscope/text-embedding-v4", source));
        when(snapshots.find("dashscope/text-embedding-v4")).thenReturn(Optional.of(source));
        ModelCatalogService service = service(overlays, channels, prices, snapshots);

        ModelCatalogService.ModelSnapshot view = service.snapshots().getFirst();
        assertThat(view.state()).isEqualTo("ready");
        assertThat(view.defaultState()).isEqualTo("ready");
        assertThat(view.descriptor().purpose()).isEqualTo(ModelPurpose.EMBEDDING);
        assertThat(view.descriptor().effectiveDimension()).isEqualTo(1024);
        assertThat(view.descriptor().dimensionOptions()).contains(512, 1024);
        assertThatCode(() -> service.requireDefaultReady("dashscope/text-embedding-v4",
                ModelPurpose.EMBEDDING, BillingProfile.EMBEDDING_INPUT)).doesNotThrowAnyException();
        assertThatCode(() -> service.requireGatewayReady("dashscope/text-embedding-v4",
                ModelPurpose.EMBEDDING, BillingProfile.EMBEDDING_INPUT)).doesNotThrowAnyException();
        assertThatThrownBy(() -> service.requireDefaultReady("dashscope/text-embedding-v4",
                ModelPurpose.CHAT, BillingProfile.CHAT_TOKEN))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo("MODEL_NOT_READY");
                    assertThat(e.extraProperties().get("model_state")).isEqualTo("kind_mismatch");
                });

        OverlayDO disabledOverlay = new OverlayDO("dashscope/text-embedding-v4", false, null, null, null);
        when(overlays.list()).thenReturn(List.of(disabledOverlay));
        when(overlays.find("dashscope/text-embedding-v4")).thenReturn(Optional.of(disabledOverlay));
        ModelCatalogService disabled = service(overlays, channels, prices, snapshots);
        ModelCatalogService.ModelSnapshot disabledView = disabled.snapshots().getFirst();
        assertThat(disabledView.state()).isEqualTo("disabled");
        assertThat(disabledView.defaultState()).isEqualTo("disabled");
        assertThatThrownBy(() -> disabled.requireDefaultReady("dashscope/text-embedding-v4",
                ModelPurpose.EMBEDDING, BillingProfile.EMBEDDING_INPUT))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.code()).isEqualTo("MODEL_NOT_READY"));
    }

    @Test
    void unknownEmbeddingModelIsIncompleteUntilOperatorCompletesDimensionSpec() {
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = channel("dashscope",
                "[{\"model_id\":\"dashscope/new-embed\",\"upstream_model_id\":\"new-embed\"}]");
        when(overlays.list()).thenReturn(List.of());
        when(channels.list()).thenReturn(List.of(channel));
        stubCompletePrice(prices, "dashscope/new-embed", BillingProfile.EMBEDDING_INPUT);

        ObjectNode purposeOnly = (ObjectNode) mapper.readTree(
                "{\"operator_overrides\":{\"model_purpose\":\"embedding\","
                        + "\"billing_profile\":\"embedding_input\"},\"embedding_dimensions\":null,"
                        + "\"capabilities_norm\":[\"embedding\"]}");
        when(snapshots.findAll()).thenReturn(Map.of("dashscope/new-embed", purposeOnly));
        ModelCatalogService service = service(overlays, channels, prices, snapshots);
        assertThat(service.snapshots().getFirst().state()).isEqualTo("embedding_dimension_incomplete");

        ObjectNode completed = (ObjectNode) mapper.readTree(
                "{\"operator_overrides\":{\"model_purpose\":\"embedding\","
                        + "\"billing_profile\":\"embedding_input\","
                        + "\"embedding_dimension_options\":[256,512,768,1024],"
                        + "\"embedding_dimension_default\":1024,"
                        + "\"embedding_dimensions\":768},\"embedding_dimensions\":null,"
                        + "\"capabilities_norm\":[\"embedding\"]}");
        when(snapshots.findAll()).thenReturn(Map.of("dashscope/new-embed", completed));
        ModelCatalogService ready = service(overlays, channels, prices, snapshots);
        ModelCatalogService.ModelSnapshot view = ready.snapshots().getFirst();
        assertThat(view.state()).isEqualTo("ready");
        assertThat(view.descriptor().effectiveDimension()).isEqualTo(768);
    }

    @Test
    void unknownModelStaysFailClosedAndCannotBecomeAnyDefault() {
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = channel("dashscope",
                "[{\"model_id\":\"dashscope/never-registered\",\"upstream_model_id\":\"never-registered\"}]");
        when(overlays.list()).thenReturn(List.of());
        when(channels.list()).thenReturn(List.of(channel));
        stubCompletePrice(prices, "dashscope/never-registered", BillingProfile.CHAT_TOKEN);
        when(snapshots.findAll()).thenReturn(Map.of());
        when(snapshots.find("dashscope/never-registered")).thenReturn(Optional.empty());
        ModelCatalogService service = service(overlays, channels, prices, snapshots);

        ModelCatalogService.ModelSnapshot view = service.snapshots().getFirst();
        assertThat(view.state()).isEqualTo("model_unknown");
        assertThat(view.defaultState()).isEqualTo("model_unknown");
        for (ModelPurpose purpose : List.of(ModelPurpose.CHAT, ModelPurpose.EMBEDDING, ModelPurpose.RERANK)) {
            BillingProfile profile = switch (purpose) {
                case CHAT -> BillingProfile.CHAT_TOKEN;
                case EMBEDDING -> BillingProfile.EMBEDDING_INPUT;
                case RERANK -> BillingProfile.RERANK_INPUT;
                default -> BillingProfile.UNKNOWN;
            };
            assertThatThrownBy(() -> service.requireDefaultReady("dashscope/never-registered", purpose, profile))
                    .isInstanceOfSatisfying(ApiException.class,
                            e -> assertThat(e.code()).isEqualTo("MODEL_NOT_READY"));
        }
    }

    @Test
    void rerankModelDoesNotRequireDimensionsAndIsReadyWithRerankInputPrice() {
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = channel("dashscope",
                "[{\"model_id\":\"dashscope/qwen3-rerank\",\"upstream_model_id\":\"qwen3-rerank\"}]");
        when(overlays.list()).thenReturn(List.of());
        when(channels.list()).thenReturn(List.of(channel));
        stubCompletePrice(prices, "dashscope/qwen3-rerank", BillingProfile.RERANK_INPUT);
        when(snapshots.findAll()).thenReturn(Map.of());
        when(snapshots.find("dashscope/qwen3-rerank")).thenReturn(Optional.empty());
        ModelCatalogService service = service(overlays, channels, prices, snapshots);

        ModelCatalogService.ModelSnapshot view = service.snapshots().getFirst();
        assertThat(view.state()).isEqualTo("ready");
        assertThat(view.descriptor().purpose()).isEqualTo(ModelPurpose.RERANK);
        assertThat(view.descriptor().effectiveDimension()).isNull();
        assertThatCode(() -> service.requireDefaultReady("dashscope/qwen3-rerank",
                ModelPurpose.RERANK, BillingProfile.RERANK_INPUT)).doesNotThrowAnyException();
    }

    @Test
    void chatModelWithoutShelfOverlayHasDefaultStateReadyButLiveStatePendingConfig() {
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = channel("dashscope",
                "[{\"model_id\":\"dashscope/qwen4-max\",\"upstream_model_id\":\"qwen4-max\"}]");
        when(overlays.list()).thenReturn(List.of());
        when(channels.list()).thenReturn(List.of(channel));
        when(overlays.find("dashscope/qwen4-max")).thenReturn(Optional.empty());
        stubCompletePrice(prices, "dashscope/qwen4-max", BillingProfile.CHAT_TOKEN);
        when(snapshots.findAll()).thenReturn(Map.of());
        when(snapshots.find("dashscope/qwen4-max")).thenReturn(Optional.empty());
        ModelCatalogService service = service(overlays, channels, prices, snapshots);

        ModelCatalogService.ModelSnapshot view = service.snapshots().getFirst();
        assertThat(view.state()).isEqualTo("pending_config");
        assertThat(view.defaultState()).isEqualTo("ready");
        assertThatCode(() -> service.requireDefaultReady("dashscope/qwen4-max")).doesNotThrowAnyException();
        assertThatThrownBy(() -> service.requireReady("dashscope/qwen4-max"))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.code()).isEqualTo("MODEL_NOT_READY"));
    }

    private static void stubCompletePrice(PriceModelQueryService prices, String modelId, BillingProfile profile) {
        boolean inputOnly = profile.inputOnly();
        ModelPriceVersionDO platform = new ModelPriceVersionDO(
                "price-1", modelId, 1, profile, BigDecimal.ONE, BigDecimal.valueOf(100),
                BigDecimal.TEN,
                inputOnly ? null : BigDecimal.ZERO,
                inputOnly ? null : BigDecimal.ZERO,
                inputOnly ? null : BigDecimal.TEN,
                null,
                BigDecimal.ZERO, Instant.parse("2026-01-01T00:00:00Z"), null);
        ProviderPriceVersionDO provider = new ProviderPriceVersionDO(
                "prov-1", modelId, 1, "CNY", "每百万tokens", profile,
                PriceDimensionState.PRICED, BigDecimal.ONE,
                inputOnly ? PriceDimensionState.NOT_APPLICABLE : PriceDimensionState.DECLARED_FREE, null,
                inputOnly ? PriceDimensionState.NOT_APPLICABLE : PriceDimensionState.DECLARED_FREE, null,
                inputOnly ? PriceDimensionState.NOT_APPLICABLE : PriceDimensionState.DECLARED_FREE, null, null);
        when(prices.findEffectiveModelPrice(anyString(), any())).thenReturn(Optional.of(platform));
        when(prices.findLatestProviderPrice(anyString())).thenReturn(Optional.of(provider));
        when(prices.effectiveAt(anyString(), any()))
                .thenReturn(Optional.of(new PriceModelQueryService.EffectivePrice(
                        platform, provider, List.of(), List.of())));
    }
}
