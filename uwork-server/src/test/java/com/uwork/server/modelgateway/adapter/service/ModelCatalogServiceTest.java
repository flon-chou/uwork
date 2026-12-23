package adapter.service;

import com.uwork.server.commerce.model.ModelKind;
import com.uwork.server.commerce.model.PricingScheme;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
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

    @Test
    void deployedModelDoesNotRequireAdapterMetadata() {
        ObjectMapper mapper = new ObjectMapper();
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ChannelDO channel = new ChannelDO(
                "ch1", "测试渠道", "deepseek", null, null,
                "cipher".getBytes(StandardCharsets.UTF_8),
                "[{\"model_id\":\"model-a\",\"upstream_model_id\":\"model-a\"}]",
                "active", null, null, null, null, null);
        when(overlays.list()).thenReturn(List.of(new OverlayDO("model-a", true, "medium", null, null)));
        when(channels.list()).thenReturn(List.of(channel));
        when(prices.listModelIds()).thenReturn(List.of("model-a"));
        when(prices.findEffectiveModelPrice(anyString(), any())).thenReturn(Optional.empty());
        when(prices.findLatestProviderPrice(anyString())).thenReturn(Optional.empty());

        ModelCatalogService service = new ModelCatalogService(
                mapper, overlays, channels, prices, mock(ModelSyncRepository.class),
                mock(com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository.class),
                ClockHolder.system());

        assertThat(service.snapshots())
                .extracting(ModelCatalogService.ModelSnapshot::modelId)
                .containsExactly("model-a");
        assertThat(service.snapshots().getFirst().state()).isEqualTo("missing_price");
    }

    @Test
    void embeddingModelWithoutEffectiveDimensionsIsIncompleteWhileReadyOnceFilled() {
        ObjectMapper mapper = new ObjectMapper();
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = new ChannelDO(
                "ch1", "测试渠道", "dashscope", null, null,
                "cipher".getBytes(StandardCharsets.UTF_8),
                "[{\"model_id\":\"dashscope/emb\",\"upstream_model_id\":\"emb\","
                        + "\"capabilities\":[\"embedding\"]}]",
                "active", null, null, null, null, null);
        when(overlays.list()).thenReturn(List.of(new OverlayDO("dashscope/emb", true, null, null, null)));
        when(channels.list()).thenReturn(List.of(channel));
        stubCompletePrice(prices, "dashscope/emb");

        ObjectNode missing = (ObjectNode) mapper.readTree(
                "{\"operator_overrides\":{},\"embedding_dimensions\":null,\"capabilities_norm\":null}");
        when(snapshots.findAll()).thenReturn(Map.of("dashscope/emb", missing));
        ModelCatalogService service = new ModelCatalogService(
                mapper, overlays, channels, prices, snapshots,
                mock(com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository.class),
                ClockHolder.system());
        assertThat(service.snapshots().getFirst().state()).isEqualTo("embedding_dimension_incomplete");

        // 运营覆盖优先：补齐维度后转 ready
        ObjectNode overridden = (ObjectNode) mapper.readTree(
                "{\"operator_overrides\":{\"embedding_dimensions\":1024},"
                        + "\"embedding_dimensions\":null,\"capabilities_norm\":null}");
        when(snapshots.findAll()).thenReturn(Map.of("dashscope/emb", overridden));
        assertThat(service.snapshots().getFirst().state()).isEqualTo("ready");

        // 清除运营覆盖回退上游快照值
        ObjectNode upstream = (ObjectNode) mapper.readTree(
                "{\"operator_overrides\":{},\"embedding_dimensions\":768,\"capabilities_norm\":null}");
        when(snapshots.findAll()).thenReturn(Map.of("dashscope/emb", upstream));
        assertThat(service.snapshots().getFirst().state()).isEqualTo("ready");
    }

    @Test
    void nonEmbeddingModelIsNotAffectedByMissingDimensions() {
        ObjectMapper mapper = new ObjectMapper();
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = new ChannelDO(
                "ch1", "测试渠道", "deepseek", null, null,
                "cipher".getBytes(StandardCharsets.UTF_8),
                "[{\"model_id\":\"deepseek/chat\",\"upstream_model_id\":\"chat\"}]",
                "active", null, null, null, null, null);
        when(overlays.list()).thenReturn(List.of(new OverlayDO("deepseek/chat", true, null, null, null)));
        when(channels.list()).thenReturn(List.of(channel));
        stubCompletePrice(prices, "deepseek/chat");
        when(snapshots.findAll()).thenReturn(Map.of());

        ModelCatalogService service = new ModelCatalogService(
                mapper, overlays, channels, prices, snapshots,
                mock(com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository.class),
                ClockHolder.system());

        assertThat(service.snapshots().getFirst().state()).isEqualTo("ready");
    }

    @Test
    void embeddingModelReadyWithoutShelfOverlay() {
        ObjectMapper mapper = new ObjectMapper();
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = new ChannelDO(
                "ch1", "测试渠道", "dashscope", null, null,
                "cipher".getBytes(StandardCharsets.UTF_8),
                "[{\"model_id\":\"dashscope/emb\",\"upstream_model_id\":\"emb\","
                        + "\"capabilities\":[\"embedding\"]}]",
                "active", null, null, null, null, null);
        when(overlays.list()).thenReturn(List.of());
        when(channels.list()).thenReturn(List.of(channel));
        stubCompletePrice(prices, "dashscope/emb");
        ObjectNode snapshot = (ObjectNode) mapper.readTree(
                "{\"operator_overrides\":{\"embedding_dimensions\":1024},"
                        + "\"embedding_dimensions\":null,\"capabilities_norm\":null}");
        when(snapshots.findAll()).thenReturn(Map.of("dashscope/emb", snapshot));
        when(snapshots.find("dashscope/emb")).thenReturn(Optional.of(snapshot));
        ModelCatalogService service = new ModelCatalogService(
                mapper, overlays, channels, prices, snapshots,
                mock(com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository.class),
                ClockHolder.system());

        ModelCatalogService.ModelSnapshot view = service.snapshots().getFirst();
        assertThat(view.state()).isEqualTo("ready");
        assertThat(view.defaultState()).isEqualTo("ready");
        assertThatCode(() -> service.requireDefaultReady("dashscope/emb")).doesNotThrowAnyException();
        assertThatCode(() -> service.requireGatewayReady("dashscope/emb")).doesNotThrowAnyException();

        // 显式下架（覆盖层 is_available=false）仍阻断默认与网关
        OverlayDO disabledOverlay = new OverlayDO("dashscope/emb", false, null, null, null);
        when(overlays.list()).thenReturn(List.of(disabledOverlay));
        when(overlays.find("dashscope/emb")).thenReturn(Optional.of(disabledOverlay));
        ModelCatalogService disabled = new ModelCatalogService(
                mapper, overlays, channels, prices, snapshots,
                mock(com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository.class),
                ClockHolder.system());
        ModelCatalogService.ModelSnapshot disabledView = disabled.snapshots().getFirst();
        assertThat(disabledView.state()).isEqualTo("disabled");
        assertThat(disabledView.defaultState()).isEqualTo("disabled");
        assertThatThrownBy(() -> disabled.requireDefaultReady("dashscope/emb"))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.code()).isEqualTo("MODEL_NOT_READY"));
    }

    @Test
    void chatModelWithoutShelfOverlayHasDefaultStateReadyButLiveStatePendingConfig() {
        ObjectMapper mapper = new ObjectMapper();
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = new ChannelDO(
                "ch1", "测试渠道", "deepseek", null, null,
                "cipher".getBytes(StandardCharsets.UTF_8),
                "[{\"model_id\":\"deepseek/chat\",\"upstream_model_id\":\"chat\"}]",
                "active", null, null, null, null, null);
        when(overlays.list()).thenReturn(List.of());
        when(channels.list()).thenReturn(List.of(channel));
        stubCompletePrice(prices, "deepseek/chat");
        when(snapshots.findAll()).thenReturn(Map.of());
        ModelCatalogService service = new ModelCatalogService(
                mapper, overlays, channels, prices, snapshots,
                mock(com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository.class),
                ClockHolder.system());

        ModelCatalogService.ModelSnapshot view = service.snapshots().getFirst();
        assertThat(view.state()).isEqualTo("pending_config");
        assertThat(view.defaultState()).isEqualTo("ready");
        assertThatCode(() -> service.requireDefaultReady("deepseek/chat")).doesNotThrowAnyException();
        assertThatThrownBy(() -> service.requireReady("deepseek/chat"))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.code()).isEqualTo("MODEL_NOT_READY"));
    }

    @Test
    void rerankModelWithoutOverlayIsReadyAndKindMismatchIsRejected() {
        ObjectMapper mapper = new ObjectMapper();
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = new ChannelDO(
                "ch1", "测试渠道", "dashscope", null, null,
                "cipher".getBytes(StandardCharsets.UTF_8),
                "[{\"model_id\":\"dashscope/rerank\",\"upstream_model_id\":\"rerank\","
                        + "\"capabilities\":[\"rerank\"]}]",
                "active", null, null, null, null, null);
        when(overlays.list()).thenReturn(List.of());
        when(channels.list()).thenReturn(List.of(channel));
        stubCompletePrice(prices, "dashscope/rerank");
        when(snapshots.findAll()).thenReturn(Map.of());
        when(snapshots.find("dashscope/rerank")).thenReturn(Optional.empty());
        ModelCatalogService service = new ModelCatalogService(
                mapper, overlays, channels, prices, snapshots,
                mock(com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository.class),
                ClockHolder.system());

        ModelCatalogService.ModelSnapshot view = service.snapshots().getFirst();
        assertThat(view.state()).isEqualTo("ready");
        assertThat(view.defaultState()).isEqualTo("ready");
        assertThat(view.kind()).isEqualTo(ModelKind.RERANK);
        assertThat(view.pricingScheme()).isEqualTo(PricingScheme.INPUT_TOKEN_ONLY);
        assertThatCode(() -> service.requireDefaultReady("dashscope/rerank", ModelKind.RERANK))
                .doesNotThrowAnyException();
        assertThatCode(() -> service.requireGatewayReady("dashscope/rerank", ModelKind.RERANK))
                .doesNotThrowAnyException();
        assertThatThrownBy(() -> service.requireDefaultReady("dashscope/rerank", ModelKind.EMBEDDING))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo("MODEL_NOT_READY");
                    assertThat(e.extraProperties().get("model_state")).isEqualTo("kind_mismatch");
                });
        assertThatThrownBy(() -> service.requireGatewayReady("dashscope/rerank", ModelKind.EMBEDDING))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo("GATEWAY_MODEL_NOT_FOUND");
                    assertThat(e.extraProperties().get("model_state")).isEqualTo("kind_mismatch");
                });
    }

    private static void stubCompletePrice(PriceModelQueryService prices, String modelId) {
        ModelPriceVersionDO platform = new ModelPriceVersionDO(
                "price-1", modelId, 1, BigDecimal.ONE, BigDecimal.valueOf(100),
                BigDecimal.TEN, BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.TEN, null,
                BigDecimal.ZERO, Instant.parse("2026-01-01T00:00:00Z"), null);
        ProviderPriceVersionDO provider = new ProviderPriceVersionDO(
                "prov-1", modelId, 1, "CNY", "每百万tokens",
                PriceDimensionState.PRICED, BigDecimal.ONE,
                PriceDimensionState.DECLARED_FREE, null,
                PriceDimensionState.DECLARED_FREE, null,
                PriceDimensionState.DECLARED_FREE, null, null);
        when(prices.findEffectiveModelPrice(anyString(), any())).thenReturn(Optional.of(platform));
        when(prices.findLatestProviderPrice(anyString())).thenReturn(Optional.of(provider));
        when(prices.effectiveAt(anyString(), any()))
                .thenReturn(Optional.of(new PriceModelQueryService.EffectivePrice(
                        platform, provider, List.of(), List.of())));
    }
}
