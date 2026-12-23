package com.uwork.server.modelgateway.adapter.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.commerce.model.ModelClassification;
import com.uwork.server.commerce.model.ModelKind;
import com.uwork.server.commerce.model.PricingScheme;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.service.NativeModelCatalogService;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

class ModelClassificationServiceTest {
    final ObjectMapper json = new ObjectMapper();

    @Test
    void trMapsToRerankAndEmbeddingToInputOnly() {
        JsonNode raw = json.readTree("{\"model\":\"qwen3-rerank\",\"capabilities\":[\"TR\"]}");
        var parsed = NativeModelCatalogService.parse(json, "dashscope", raw);
        assertThat(parsed.path("capabilities_norm").toString()).isEqualTo("[\"rerank\"]");
        ModelClassification rerank = ModelClassification.classify(List.of("rerank"));
        assertThat(rerank.kind()).isEqualTo(ModelKind.RERANK);
        assertThat(rerank.pricingScheme()).isEqualTo(PricingScheme.INPUT_TOKEN_ONLY);
    }

    @Test
    void classifyDerivesKindAndSchemeFromCapabilities() {
        assertThat(ModelClassification.classify(List.of("embedding")))
                .isEqualTo(new ModelClassification(ModelKind.EMBEDDING, PricingScheme.INPUT_TOKEN_ONLY));
        assertThat(ModelClassification.classify(List.of("text", "rerank")))
                .isEqualTo(new ModelClassification(ModelKind.RERANK, PricingScheme.INPUT_TOKEN_ONLY));
        assertThat(ModelClassification.classify(List.of("text", "thinking")))
                .isEqualTo(new ModelClassification(ModelKind.CHAT, PricingScheme.TOKEN_FOUR_DIM));
        assertThat(ModelClassification.classify(null))
                .isEqualTo(new ModelClassification(ModelKind.CHAT, PricingScheme.TOKEN_FOUR_DIM));
    }

    @Test
    void servicePrefersCatalogOverrideThenSnapshotAndFallsBackToChat() {
        ChannelRepository channels = mock(ChannelRepository.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = mock(ChannelDO.class);
        when(channel.modelCatalogJson()).thenReturn("""
                [{"model_id":"dashscope/rerank-1","upstream_model_id":"rerank-1","capabilities":["rerank"]},
                 {"model_id":"dashscope/snap-emb","upstream_model_id":"snap-emb"}]
                """);
        when(channels.list()).thenReturn(List.of(channel));
        ObjectNode snapshot = json.createObjectNode();
        snapshot.set("capabilities_norm", json.readTree("[\"embedding\"]"));
        when(snapshots.find("dashscope/snap-emb")).thenReturn(Optional.of(snapshot));
        when(snapshots.find("dashscope/rerank-1")).thenReturn(Optional.empty());
        when(snapshots.find("other/unknown")).thenReturn(Optional.empty());
        ModelClassificationService service = new ModelClassificationService(json, channels, snapshots);

        assertThat(service.classify("dashscope/rerank-1"))
                .isEqualTo(new ModelClassification(ModelKind.RERANK, PricingScheme.INPUT_TOKEN_ONLY));
        assertThat(service.classify("dashscope/snap-emb"))
                .isEqualTo(new ModelClassification(ModelKind.EMBEDDING, PricingScheme.INPUT_TOKEN_ONLY));
        assertThat(service.classify("other/unknown"))
                .isEqualTo(new ModelClassification(ModelKind.CHAT, PricingScheme.TOKEN_FOUR_DIM));
    }

    @Test
    void classifyAllReadsChannelsAndSnapshotsOnceForBatch() {
        ChannelRepository channels = mock(ChannelRepository.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        ChannelDO channel = mock(ChannelDO.class);
        when(channel.modelCatalogJson()).thenReturn("""
                [{"model_id":"dashscope/rerank-1","upstream_model_id":"rerank-1","capabilities":["rerank"]},
                 {"model_id":"dashscope/snap-emb","upstream_model_id":"snap-emb"}]
                """);
        when(channels.list()).thenReturn(List.of(channel));
        ObjectNode snapshot = json.createObjectNode();
        snapshot.set("capabilities_norm", json.readTree("[\"embedding\"]"));
        when(snapshots.findAll()).thenReturn(Map.of("dashscope/snap-emb", snapshot));
        ModelClassificationService service = new ModelClassificationService(json, channels, snapshots);

        Map<String, ModelClassification> classifications = service.classifyAll(
                List.of("dashscope/rerank-1", "dashscope/snap-emb", "other/chat"));

        assertThat(classifications.get("dashscope/rerank-1"))
                .isEqualTo(new ModelClassification(ModelKind.RERANK, PricingScheme.INPUT_TOKEN_ONLY));
        assertThat(classifications.get("dashscope/snap-emb"))
                .isEqualTo(new ModelClassification(ModelKind.EMBEDDING, PricingScheme.INPUT_TOKEN_ONLY));
        assertThat(classifications.get("other/chat"))
                .isEqualTo(new ModelClassification(ModelKind.CHAT, PricingScheme.TOKEN_FOUR_DIM));
        verify(channels, times(1)).list();
        verify(snapshots, times(1)).findAll();
        verify(snapshots, never()).find(anyString());
    }
}
