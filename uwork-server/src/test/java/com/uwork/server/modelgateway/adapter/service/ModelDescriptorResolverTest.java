package com.uwork.server.modelgateway.adapter.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.uwork.server.common.BillingProfile;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.adapter.model.DescriptorSource;
import com.uwork.server.modelgateway.adapter.model.ModelDescriptor;
import com.uwork.server.modelgateway.adapter.model.ModelMetadataRegistry;
import com.uwork.server.common.ModelPurpose;
import com.uwork.server.modelgateway.adapter.model.PriceCallMode;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.service.NativeModelCatalogService;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** 模型描述解析：运营覆盖 > 供应商模型元数据登记 > unknown；真实 TR 快照不能推导用途。 */
class ModelDescriptorResolverTest {

    private static final String FIXTURE = "/fixtures/model_metadata/dashscope-real-snapshot-2026-12.json";
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void sameTrCapabilityCanResolveDifferentPurposesByRegistry() throws Exception {
        Fixture fixture = fixture();
        ModelDescriptor embedding = fixture.resolver.resolve("dashscope/text-embedding-v4");
        assertThat(embedding.purpose()).isEqualTo(ModelPurpose.EMBEDDING);
        assertThat(embedding.billingProfile()).isEqualTo(BillingProfile.EMBEDDING_INPUT);
        assertThat(embedding.source()).isEqualTo(DescriptorSource.REGISTRY);
        assertThat(embedding.dimensionOptions()).containsExactly(64, 128, 256, 512, 768, 1024, 1536, 2048);
        assertThat(embedding.dimensionDefault()).isEqualTo(1024);
        assertThat(embedding.effectiveDimension()).isEqualTo(1024);
        assertThat(embedding.capabilities()).containsExactly("embedding");
        assertThat(embedding.priceTypeBindings().get("embedding_token"))
                .isEqualTo(new com.uwork.server.modelgateway.adapter.model.PriceTypeBinding(
                        PriceCallMode.REALTIME, "input_uncached"));
        assertThat(embedding.priceTypeBindings().get("embedding_token_batch").mode())
                .isEqualTo(PriceCallMode.BATCH);

        ModelDescriptor rerank = fixture.resolver.resolve("dashscope/qwen3-rerank");
        assertThat(rerank.purpose()).isEqualTo(ModelPurpose.RERANK);
        assertThat(rerank.billingProfile()).isEqualTo(BillingProfile.RERANK_INPUT);
        assertThat(rerank.source()).isEqualTo(DescriptorSource.REGISTRY);
        // TR 只映射展示能力 embedding；登记的 rerank 模型由 registry 补展示能力 rerank（不作为用途推导）
        assertThat(rerank.capabilities()).containsExactly("embedding", "rerank");
        assertThat(rerank.dimensionOptions()).isEmpty();
        assertThat(rerank.dimensionDefault()).isNull();
        assertThat(rerank.effectiveDimension()).isNull();

        // 真实快照中两者 capabilities_raw 都是 ["TR"]
        JsonNode embeddingRaw = fixture.snapshot("dashscope/text-embedding-v4").path("capabilities_raw");
        JsonNode rerankRaw = fixture.snapshot("dashscope/qwen3-rerank").path("capabilities_raw");
        assertThat(embeddingRaw.toString()).isEqualTo("[\"TR\"]");
        assertThat(rerankRaw.toString()).isEqualTo("[\"TR\"]");
        assertThat(fixture.snapshot("dashscope/qwen3-rerank").path("capabilities_norm").toString())
                .isEqualTo("[\"embedding\"]");
    }

    @Test
    void unknownModelDoesNotFallbackToChat() throws Exception {
        Fixture fixture = fixture();
        ModelDescriptor descriptor = fixture.resolver.resolve("dashscope/qwen-new-unknown");
        assertThat(descriptor.purpose()).isEqualTo(ModelPurpose.UNKNOWN);
        assertThat(descriptor.billingProfile()).isEqualTo(BillingProfile.UNKNOWN);
        assertThat(descriptor.source()).isEqualTo(DescriptorSource.UNKNOWN);
        assertThat(descriptor.capabilities()).doesNotContain("rerank", "chat");
        ModelDescriptor absent = fixture.resolver.resolve("dashscope/new-unknown");
        assertThat(absent.purpose()).isEqualTo(ModelPurpose.UNKNOWN);
        assertThat(absent.billingProfile()).isEqualTo(BillingProfile.UNKNOWN);
        assertThat(absent.effectiveDimension()).isNull();
    }

    @Test
    void decisionPurposeAndProfileArePairedAndRegistered() throws Exception {
        assertThat(ModelPurpose.ofCode("decision")).isEqualTo(ModelPurpose.DECISION);
        assertThat(BillingProfile.ofCode("decision_input")).isEqualTo(BillingProfile.DECISION_INPUT);
        assertThat(BillingProfile.DECISION_INPUT.inputOnly()).isTrue();
        assertThat(BillingProfile.DECISION_INPUT.appliesTo("input_uncached")).isTrue();
        assertThat(BillingProfile.DECISION_INPUT.appliesTo("output")).isFalse();
        assertThat(ModelMetadataRegistry.profileFor(ModelPurpose.DECISION))
                .isEqualTo(BillingProfile.DECISION_INPUT);
        assertThat(ModelMetadataRegistry.purposeFor(BillingProfile.DECISION_INPUT))
                .isEqualTo(ModelPurpose.DECISION);
        Fixture fixture = fixture();
        ModelDescriptor descriptor = fixture.resolver.resolve("dashscope/decision-model");
        assertThat(descriptor.purpose()).isEqualTo(ModelPurpose.DECISION);
        assertThat(descriptor.billingProfile()).isEqualTo(BillingProfile.DECISION_INPUT);
        assertThat(descriptor.source()).isEqualTo(DescriptorSource.REGISTRY);
        assertThat(descriptor.priceTypeBindings().get("input_token"))
                .isEqualTo(new com.uwork.server.modelgateway.adapter.model.PriceTypeBinding(
                        PriceCallMode.REALTIME, "input_uncached"));
    }

    @Test
    void dashscopeQwen435bRegisteredAsChat() throws Exception {
        Fixture fixture = fixture();
        ModelDescriptor descriptor = fixture.resolver.resolve("dashscope/qwen4-35b-a3b");
        assertThat(descriptor.purpose()).isEqualTo(ModelPurpose.CHAT);
        assertThat(descriptor.billingProfile()).isEqualTo(BillingProfile.CHAT_TOKEN);
        assertThat(descriptor.source()).isEqualTo(DescriptorSource.REGISTRY);
    }

    @Test
    void operatorOverrideWinsOverRegistryAndSurvivesSnapshotRefresh() throws Exception {
        Fixture fixture = fixture();
        ObjectNode overrides = (ObjectNode) json.readTree("""
                {
                  "model_purpose": "embedding",
                  "billing_profile": "embedding_input",
                  "embedding_dimension_options": [256, 512, 768, 1024],
                  "embedding_dimension_default": 1024,
                  "embedding_dimensions": 768
                }
                """);
        fixture.override("dashscope/text-embedding-v4", overrides);
        ModelDescriptor resolved = fixture.resolver.resolve("dashscope/text-embedding-v4");
        assertThat(resolved.source()).isEqualTo(DescriptorSource.OPERATOR);
        assertThat(resolved.purpose()).isEqualTo(ModelPurpose.EMBEDDING);
        assertThat(resolved.billingProfile()).isEqualTo(BillingProfile.EMBEDDING_INPUT);
        assertThat(resolved.dimensionOptions()).containsExactly(256, 512, 768, 1024);
        assertThat(resolved.dimensionDefault()).isEqualTo(1024);
        assertThat(resolved.effectiveDimension()).isEqualTo(768);

        // 模拟重新同步刷新上游快照：operator_overrides 保留，覆盖仍优先
        fixture.refreshUpstream("dashscope/text-embedding-v4");
        ModelDescriptor afterRefresh = fixture.resolver.resolve("dashscope/text-embedding-v4");
        assertThat(afterRefresh.source()).isEqualTo(DescriptorSource.OPERATOR);
        assertThat(afterRefresh.effectiveDimension()).isEqualTo(768);
    }

    @Test
    void operatorCanCompleteSpecForUnknownModelButInvalidEffectiveDimensionFailsClosed() throws Exception {
        Fixture fixture = fixture();
        ObjectNode overrides = (ObjectNode) json.readTree("""
                {
                  "model_purpose": "embedding",
                  "billing_profile": "embedding_input",
                  "embedding_dimension_options": [512, 768, 1024],
                  "embedding_dimension_default": 768,
                  "embedding_dimensions": 1024
                }
                """);
        fixture.override("dashscope/qwen-new-unknown", overrides);
        ModelDescriptor descriptor = fixture.resolver.resolve("dashscope/qwen-new-unknown");
        assertThat(descriptor.purpose()).isEqualTo(ModelPurpose.EMBEDDING);
        assertThat(descriptor.billingProfile()).isEqualTo(BillingProfile.EMBEDDING_INPUT);
        assertThat(descriptor.source()).isEqualTo(DescriptorSource.OPERATOR);
        assertThat(descriptor.dimensionOptions()).containsExactly(512, 768, 1024);
        assertThat(descriptor.dimensionDefault()).isEqualTo(768);
        assertThat(descriptor.effectiveDimension()).isEqualTo(1024);

        ObjectNode invalid = (ObjectNode) json.readTree("""
                {
                  "model_purpose": "embedding",
                  "billing_profile": "embedding_input",
                  "embedding_dimension_options": [512, 768],
                  "embedding_dimension_default": 768,
                  "embedding_dimensions": 1024
                }
                """);
        fixture.override("dashscope/qwen-new-unknown", invalid);
        ModelDescriptor failClosed = fixture.resolver.resolve("dashscope/qwen-new-unknown");
        assertThat(failClosed.dimensionOptions()).containsExactly(512, 768);
        assertThat(failClosed.effectiveDimension()).isNull();
    }

    @Test
    void registeredChatModelExplicitlyResolvesChatProfile() throws Exception {
        Fixture fixture = fixture();
        ModelDescriptor chat = fixture.resolver.resolve("dashscope/qwen4-max");
        assertThat(chat.purpose()).isEqualTo(ModelPurpose.CHAT);
        assertThat(chat.billingProfile()).isEqualTo(BillingProfile.CHAT_TOKEN);
        assertThat(chat.priceTypeBindings().keySet())
                .contains("input_token", "output_token", "thinking_output_token");
        assertThat(chat.priceTypeBindings().get("thinking_output_token").platformDimension())
                .isEqualTo("thinking_output");
        assertThat(chat.dimensionOptions()).isEmpty();
        assertThat(chat.effectiveDimension()).isNull();
    }

    @Test
    void nativeParseNeverReadsUpstreamEmbeddingDimensionsAndNeverMapsTrToRerank() throws Exception {
        JsonNode fixtureRoot = json.readTree(fixtureStream());
        for (JsonNode model : fixtureRoot.path("output").path("models")) {
            JsonNode parsed = NativeModelCatalogService.parse(json, "dashscope", model);
            assertThat(parsed.path("embedding_dimensions").isNull())
                    .as(model.path("model").asText()).isTrue();
            assertThat(parsed.path("capabilities_norm").toString())
                    .as(model.path("model").asText()).doesNotContain("rerank");
        }
        JsonNode tr = NativeModelCatalogService.parse(json, "dashscope", json.readTree("""
                {"model":"text-embedding-v4","capabilities":["TR"],"model_info":{"embedding_dimensions":1024}}
                """));
        assertThat(tr.path("capabilities_norm").toString()).isEqualTo("[\"embedding\"]");
        assertThat(tr.path("embedding_dimensions").isNull()).isTrue();
        JsonNode me = NativeModelCatalogService.parse(json, "dashscope", json.readTree("""
                {"model":"x","capabilities":["ME"]}
                """));
        assertThat(me.path("capabilities_norm").toString()).isEqualTo("[\"embedding\"]");
    }

    private InputStream fixtureStream() throws Exception {
        InputStream input = getClass().getResourceAsStream(FIXTURE);
        assertThat(input).as("黄金夹具必须存在").isNotNull();
        return input;
    }

    private Fixture fixture() throws Exception {
        JsonNode root;
        try (InputStream input = fixtureStream()) {
            root = json.readTree(input);
        }
        Map<String, JsonNode> snapshotByModel = new LinkedHashMap<>();
        List<CatalogEntry> entries = new ArrayList<>();
        for (JsonNode model : root.path("output").path("models")) {
            String upstreamId = model.path("model").asText();
            String modelId = "dashscope/" + upstreamId;
            ObjectNode parsed = (ObjectNode) json.valueToTree(
                    NativeModelCatalogService.parse(json, "dashscope", model));
            parsed.put("model_id", modelId);
            parsed.put("synced_at", "2026-12-24T00:00:00Z");
            if (!parsed.has("operator_overrides") || parsed.path("operator_overrides").isNull()) {
                parsed.set("operator_overrides", json.createObjectNode());
            }
            snapshotByModel.put(modelId, parsed);
            entries.add(new CatalogEntry(modelId, upstreamId, List.of()));
        }
        ChannelDO channel = new ChannelDO(
                "ch-dashscope", "百炼夹具", "dashscope", null, null,
                "cipher".getBytes(), json.writeValueAsString(entries), "active",
                null, null, null, null, null);
        ChannelRepository channels = mock(ChannelRepository.class);
        ModelSyncRepository snapshots = mock(ModelSyncRepository.class);
        when(channels.list()).thenReturn(List.of(channel));
        for (Map.Entry<String, JsonNode> e : snapshotByModel.entrySet()) {
            final ObjectNode snapshot = (ObjectNode) e.getValue();
            when(snapshots.find(e.getKey())).thenReturn(Optional.of(snapshot));
        }
        when(snapshots.find(anyString())).thenAnswer(invocation ->
                Optional.ofNullable(snapshotByModel.get(invocation.getArgument(0, String.class)))
                        .map(node -> (ObjectNode) node));
        ModelDescriptorResolver resolver = new ModelDescriptorResolver(
                channels, snapshots, new ModelMetadataRegistry(json), json);
        return new Fixture(resolver, snapshotByModel);
    }

    private final class Fixture {
        final ModelDescriptorResolver resolver;
        final Map<String, JsonNode> snapshots;

        Fixture(ModelDescriptorResolver resolver, Map<String, JsonNode> snapshots) {
            this.resolver = resolver;
            this.snapshots = snapshots;
        }

        JsonNode snapshot(String modelId) {
            return snapshots.get(modelId);
        }

        void override(String modelId, ObjectNode overrides) {
            ((ObjectNode) snapshots.get(modelId)).set("operator_overrides", overrides.deepCopy());
        }

        void refreshUpstream(String modelId) throws Exception {
            ObjectNode snapshot = (ObjectNode) snapshots.get(modelId);
            snapshot.put("synced_at", "2026-12-24T01:00:00Z");
            snapshot.put("name", "重新同步后的名称");
            snapshot.set("embedding_dimensions", json.nullNode());
        }
    }
}
