package com.uwork.server.it;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.modelgateway.adapter.model.ChannelAdapterDefinition;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 上游同步快照（US-PLT-05/06；真实 API／MySQL＋本地 HTTP 上游）。
 * 百炼预设渠道的原生端点地址改指向本地夹具（只替换登记的 native_models_url，解析、出网与落库均走真实链路），
 * 夹具按百炼原生 {@code output.models} 形态应答；自定义地址走兼容端点 {@code data[].id}。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ModelSyncSnapshotIT extends ItBase {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ChannelKeyCipher cipher;
    @Autowired ModelSyncRepository snapshots;
    @Autowired ObjectMapper json;
    @Autowired com.uwork.server.modelgateway.adapter.service.ModelDescriptorResolver descriptors;
    @MockitoSpyBean ChannelAdapterService adapters;
    final AtomicReference<String> body = new AtomicReference<>();
    final AtomicReference<String> compatBody = new AtomicReference<>();
    final AtomicInteger statusCode = new AtomicInteger(200);
    final AtomicInteger hits = new AtomicInteger();
    final AtomicInteger compatHits = new AtomicInteger();
    final AtomicReference<CountDownLatch> gateEntered = new AtomicReference<>();
    final AtomicReference<CountDownLatch> gateRelease = new AtomicReference<>();
    HttpServer upstream;
    String token;
    static final String CHANNEL = "syncfixture";
    static final String MODEL = "dashscope/MiniMax/MiniMax-M4";

    @BeforeEach
    void setup() throws Exception {
        // 统一测试库白名单（AGENTS 红线）：本类会清空渠道与快照表，库名不在白名单内即拒绝执行
        assertThat(ItDatabase.laneDbName()).matches("uwork_cloud_it|uwork_e2e_[a-z0-9_]+|uwork_poc_[a-z0-9_]+");
        assertThat(jdbc.queryForObject("SELECT DATABASE()", String.class)).isEqualTo(ItDatabase.laneDbName());
        jdbc.update("DELETE FROM business_model_sync_diff");
        jdbc.update("DELETE FROM business_model_sync_snapshot");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_overlay");
        token = ItAccounts.bearer(GatewayProvision.bootstrapOperator(mvc, jdbc));
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "[\"TG\",\"Reasoning\",\"Unknown-Value\"]", 1000000, 131072)));
        statusCode.set(200);
        hits.set(0);
        compatHits.set(0);
        upstream = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        upstream.createContext("/api/v1/models", exchange -> respond(exchange, hits, body.get()));
        upstream.createContext("/v1/models", exchange -> respond(exchange, compatHits, compatBody.get()));
        upstream.start();
        ChannelAdapterDefinition registered = new ChannelAdapterService(json).find("dashscope").orElseThrow();
        doReturn(Optional.of(new ChannelAdapterDefinition(registered.provider(), registered.label(),
                registered.baseUrl(), registered.protocol(), registered.maxRetries(), registered.timeoutMs(),
                "http://127.0.0.1:" + upstream.getAddress().getPort() + "/api/v1/models")))
                .when(adapters).find("dashscope");
        jdbc.update("INSERT INTO business_model_channel (id,name,provider,api_key_cipher,model_catalog)"
                + " VALUES (?,?,?,?,?)", CHANNEL, "fixture", "dashscope", cipher.encrypt("sk-fixture"), "[]");
    }

    private void respond(com.sun.net.httpserver.HttpExchange exchange, AtomicInteger counter, String payload)
            throws java.io.IOException {
        counter.incrementAndGet();
        try {
            CountDownLatch release = gateRelease.get();
            if (release != null) {
                gateEntered.get().countDown();
                if (!release.await(20, TimeUnit.SECONDS)) throw new java.io.IOException("夹具闸门未释放");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        assertThat(exchange.getRequestMethod()).isEqualTo("GET");
        assertThat(exchange.getRequestHeaders().getFirst("Authorization")).isEqualTo("Bearer sk-fixture");
        byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
        exchange.sendResponseHeaders(statusCode.get(), bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    @AfterEach
    void teardown() {
        CountDownLatch release = gateRelease.getAndSet(null);
        if (release != null) release.countDown();
        if (upstream != null) upstream.stop(0);
    }

    @Test
    void syncCandidatesCarrySnapshotAndAddingStoresRawWithoutChangingReadiness() throws Exception {
        mvc.perform(post("/api/v1/admin/channels/syncfixture/models/sync").header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.candidates[0].capabilities[1]").value("thinking"))
                .andExpect(jsonPath("$.candidates[0].context_window").value(1000000))
                .andExpect(jsonPath("$.candidates[0].max_output_tokens").value(131072));
        add();
        var saved = snapshots.find(MODEL).orElseThrow();
        assertThat(saved.path("capabilities_raw").toString()).contains("Unknown-Value");
        assertThat(saved.path("capabilities_norm").toString()).isEqualTo("[\"text\",\"thinking\"]");
        assertThat(saved.path("prices_raw").size()).isEqualTo(1);
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].capabilities[1]").value("thinking"))
                .andExpect(jsonPath("$[0].context_window").value(1000000))
                .andExpect(jsonPath("$[0].state").value("pending_config"))
                .andExpect(jsonPath("$[0].capabilities_raw[2]").value("Unknown-Value"))
                .andExpect(jsonPath("$[0].synced_at").isString())
                .andExpect(jsonPath("$[0].operator_overrides").isMap())
                .andExpect(jsonPath("$[0].field_sources.capabilities").value("upstream"))
                .andExpect(jsonPath("$[0].field_sources.context_window").value("upstream"));
        mvc.perform(get("/api/v1/models").header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].max_output_tokens").value(131072))
                .andExpect(jsonPath("$[0].capabilities[1]").value("thinking"))
                .andExpect(jsonPath("$[0].is_available").value(false))
                .andExpect(jsonPath("$[0].operator_overrides").doesNotExist())
                .andExpect(jsonPath("$[0].field_sources").doesNotExist())
                .andExpect(jsonPath("$[0].capabilities_raw").doesNotExist())
                .andExpect(jsonPath("$[0].synced_at").doesNotExist());
    }

    @Test
    void syncFailureIsExplicitButAddStillSucceedsWithNullSnapshot() throws Exception {
        statusCode.set(503);
        mvc.perform(post("/api/v1/admin/channels/syncfixture/models/sync").header("Authorization", token))
                .andExpect(status().isServiceUnavailable()).andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(503)).andExpect(jsonPath("$.trace_id").isString());
        add();
        assertThat(snapshots.find(MODEL).orElseThrow().path("capabilities_norm").isNull()).isTrue();
        assertThat(snapshots.find(MODEL).orElseThrow().path("context_window").isNull()).isTrue();
    }

    @Test
    void customAddressIsCompatibleEndpointSoOnlyIdsAreConsumed() throws Exception {
        jdbc.update("UPDATE business_model_channel SET custom_base_url=?, custom_protocol='openai' WHERE id=?",
                "http://127.0.0.1:" + upstream.getAddress().getPort() + "/v1/", CHANNEL);
        compatBody.set("{\"data\":[{\"id\":\"MiniMax/MiniMax-M4\",\"model\":\"wrong-native-id\","
                + "\"capabilities\":[\"TG\",\"Reasoning\"],\"model_info\":{\"context_window\":1000000},"
                + "\"context_window\":1000000,\"max_output_tokens\":8192}]}");
        mvc.perform(post("/api/v1/admin/channels/syncfixture/models/sync").header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.candidates[0].upstream_model_id").value("MiniMax/MiniMax-M4"))
                .andExpect(jsonPath("$.candidates[0].capabilities").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.candidates[0].context_window").value(org.hamcrest.Matchers.nullValue()));
        add();
        var saved = snapshots.find(MODEL).orElseThrow();
        assertThat(saved.path("capabilities_raw").isNull()).isTrue();
        assertThat(saved.path("capabilities_norm").isNull()).isTrue();
        assertThat(saved.path("context_window").isNull()).isTrue();
        assertThat(saved.path("max_output_tokens").isNull()).isTrue();
        assertThat(hits.get()).isZero();
        assertThat(compatHits.get()).isEqualTo(2);
    }

    @Test
    void resyncListsDifferencesAndAppliesOnlyConfirmedFieldsWhilePreservingOverrides() throws Exception {
        add();
        patchModel("{\"capabilities\":[\"vision\"],\"context_window\":500000}");
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "[\"TG\"]", 2000000, 262144)));
        JsonNode diff = resync();
        assertThat(diff.path("items").size()).isEqualTo(3);
        assertThat(diff.path("items").get(0).path("operator_maintained").asBoolean()).isTrue();
        assertThat(snapshots.find(MODEL).orElseThrow().path("context_window").asLong()).isEqualTo(1000000);
        confirm(diff.path("id").asText(), "[\"context_window\",\"capabilities\"]");
        var saved = snapshots.find(MODEL).orElseThrow();
        assertThat(saved.path("context_window").asLong()).isEqualTo(2000000);
        assertThat(saved.path("max_output_tokens").asLong()).isEqualTo(131072);
        assertThat(saved.path("operator_overrides").path("context_window").asLong()).isEqualTo(500000);
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(jsonPath("$[0].context_window").value(500000))
                .andExpect(jsonPath("$[0].capabilities[0]").value("vision"))
                .andExpect(jsonPath("$[0].field_sources.context_window").value("operator"));
        mvc.perform(post("/api/v1/admin/model-sync-diffs/{id}/confirm", diff.path("id").asText())
                .header("Authorization", token).contentType("application/json").content("{\"fields\":[\"max_output_tokens\"]}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void embeddingDimensionsPatchClearAndResyncFollowOverrideRules() throws Exception {
        // 真实 dev 快照形态：capabilities_raw=["TR"]、embedding_dimensions 为空、价目含 embedding_token/batch
        body.set(nativePayload(goldenModel("text-embedding-v4")));
        mvc.perform(post("/api/v1/admin/channels/syncfixture/models")
                        .header("Authorization", token)
                        .contentType("application/json")
                        .content("{\"models\":[{\"upstream_model_id\":\"text-embedding-v4\"}]}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.added").value(1));
        String modelId = "dashscope/text-embedding-v4";
        var saved = snapshots.find(modelId).orElseThrow();
        assertThat(saved.path("capabilities_raw").toString()).isEqualTo("[\"TR\"]");
        assertThat(saved.path("capabilities_norm").toString()).isEqualTo("[\"embedding\"]");
        assertThat(saved.path("embedding_dimensions").isNull()).isTrue();
        assertThat(saved.path("prices_raw").toString()).contains("embedding_token", "embedding_token_batch");
        // 模型描述：登记带出默认维度和允许值；不读取上游 model_info.embedding_dimensions
        var descriptor = descriptors.resolve(modelId);
        assertThat(descriptor.effectiveDimension()).isEqualTo(1024);
        assertThat(descriptor.dimensionOptions()).contains(512, 1024);
        assertThat(descriptor.purpose().code()).isEqualTo("embedding");

        patchModel(modelId, "{\"embedding_dimensions\":512}");
        assertThat(descriptors.resolve(modelId).effectiveDimension()).isEqualTo(512);
        assertThat(snapshots.find(modelId).orElseThrow().path("operator_overrides")
                .path("embedding_dimensions").asInt()).isEqualTo(512);
        mvc.perform(patch("/api/v1/admin/channels/syncfixture/models").param("model_id", modelId)
                        .header("Authorization", token).contentType("application/json")
                        .content("{\"embedding_dimensions\":999}"))
                .andExpect(status().isBadRequest());
        mvc.perform(patch("/api/v1/admin/channels/syncfixture/models").param("model_id", modelId)
                        .header("Authorization", token).contentType("application/json")
                        .content("{\"embedding_dimensions\":0}"))
                .andExpect(status().isBadRequest());
        mvc.perform(patch("/api/v1/admin/channels/syncfixture/models").param("model_id", modelId)
                        .header("Authorization", token).contentType("application/json")
                        .content("{\"embedding_dimension_options\":[256,512],\"embedding_dimension_default\":1024}"))
                .andExpect(status().isBadRequest());
        patchModel(modelId, "{\"embedding_dimensions\":null}");
        assertThat(descriptors.resolve(modelId).effectiveDimension()).isEqualTo(1024);
        assertThat(snapshots.find(modelId).orElseThrow().path("operator_overrides")
                .has("embedding_dimensions")).isFalse();

        // 运营覆盖用途/形态/维度规格，重新同步确认上游能力后覆盖仍保留、解析仍以覆盖为准
        patchModel(modelId, """
                {"model_purpose":"embedding","billing_profile":"embedding_input",
                 "embedding_dimension_options":[256,512,768,1024],
                 "embedding_dimension_default":768,"embedding_dimensions":512}
                """);
        body.set(nativePayload(goldenModelWithCapabilities("text-embedding-v4", "[\"TR\",\"TG\"]")));
        JsonNode diff = json.readTree(mvc.perform(post("/api/v1/admin/channels/syncfixture/models/resync")
                        .param("model_id", modelId).header("Authorization", token))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString())
                .path("diffs").get(0);
        assertThat(diff.path("items").toString()).contains("capabilities");
        confirm(diff.path("id").asText(), "[\"capabilities\"]");
        var after = snapshots.find(modelId).orElseThrow();
        assertThat(after.path("operator_overrides").path("model_purpose").asText()).isEqualTo("embedding");
        assertThat(after.path("operator_overrides").path("billing_profile").asText()).isEqualTo("embedding_input");
        assertThat(after.path("operator_overrides").path("embedding_dimension_default").asInt()).isEqualTo(768);
        assertThat(after.path("operator_overrides").path("embedding_dimensions").asInt()).isEqualTo(512);
        var resolvedAfter = descriptors.resolve(modelId);
        assertThat(resolvedAfter.source().name()).isEqualTo("OPERATOR");
        assertThat(resolvedAfter.dimensionDefault()).isEqualTo(768);
        assertThat(resolvedAfter.effectiveDimension()).isEqualTo(512);
    }

    JsonNode goldenFixture() throws Exception {
        try (java.io.InputStream input = getClass().getResourceAsStream(
                "/fixtures/model_metadata/dashscope-real-snapshot-2026-12.json")) {
            assertThat(input).as("脱敏真实快照黄金夹具必须存在").isNotNull();
            return json.readTree(input);
        }
    }

    String goldenModel(String upstreamId) throws Exception {
        for (JsonNode model : goldenFixture().path("output").path("models")) {
            if (upstreamId.equals(model.path("model").asText())) {
                return json.writeValueAsString(model);
            }
        }
        throw new IllegalStateException("黄金夹具缺少模型：" + upstreamId);
    }

    String goldenModelWithCapabilities(String upstreamId, String capabilitiesJson) throws Exception {
        tools.jackson.databind.node.ObjectNode model =
                (tools.jackson.databind.node.ObjectNode) json.readTree(goldenModel(upstreamId));
        model.set("capabilities", json.readTree(capabilitiesJson));
        return json.writeValueAsString(model);
    }

    @Test
    void patchClearsOperatorWindowsAndRevealsUpstreamAgain() throws Exception {
        add();
        patchModel("{\"context_window\":64000,\"max_output_tokens\":4000}");
        patchModel("{\"context_window\":null,\"max_output_tokens\":null}");
        assertThat(snapshots.find(MODEL).orElseThrow().path("operator_overrides").isEmpty()).isTrue();
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(jsonPath("$[0].context_window").value(1000000))
                .andExpect(jsonPath("$[0].field_sources.context_window").value("upstream"));
        mvc.perform(patch("/api/v1/admin/channels/syncfixture/models").param("model_id", MODEL)
                .header("Authorization", token).contentType("application/json").content("{\"context_window\":0}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void nullAndExplicitEmptyCapabilitiesStayDifferentInBothViews() throws Exception {
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "null", null, null)));
        add();
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(jsonPath("$[0].capabilities").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$[0].context_window").value(org.hamcrest.Matchers.nullValue()));
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "[]", null, null)));
        JsonNode diff = resync();
        confirm(diff.path("id").asText(), "[\"capabilities\"]");
        mvc.perform(get("/api/v1/models").header("Authorization", token))
                .andExpect(jsonPath("$[0].capabilities").isArray()).andExpect(jsonPath("$[0].capabilities").isEmpty());
    }

    @Test
    void discardedDiffDoesNotApplyAndUpdatedUpstreamIdRejectsOldDiff() throws Exception {
        add();
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "[]", 2000000, 262144)));
        JsonNode diff = resync();
        confirm(diff.path("id").asText(), "[]");
        assertThat(snapshots.find(MODEL).orElseThrow().path("context_window").asLong()).isEqualTo(1000000);
        diff = resync();
        patchModel("{\"upstream_model_id\":\"other\"}");
        mvc.perform(post("/api/v1/admin/model-sync-diffs/{id}/confirm", diff.path("id").asText())
                .header("Authorization", token).contentType("application/json").content("{\"fields\":[\"context_window\"]}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void invalidBatchesAndUnknownResyncTargetAreRejectedBeforeAnyUpstreamRequest() throws Exception {
        add();
        // 改上游 ID 后原平台 ID 仍被占用：重新添加原上游 ID 会生成同一平台 ID
        patchModel("{\"upstream_model_id\":\"renamed\"}");
        String catalog = catalogJson();
        hits.set(0);
        for (String batch : List.of(
                "{\"models\":[{\"upstream_model_id\":\"fresh\"},null]}",
                "{\"models\":[{\"upstream_model_id\":\"  \"}]}",
                "{\"models\":[{\"upstream_model_id\":\"" + "u".repeat(90) + "\"}]}",
                "{\"models\":[{\"upstream_model_id\":\"fresh\",\"capabilities\":[\"bogus\"]}]}",
                "{\"models\":[{\"upstream_model_id\":\"fresh\"},{\"upstream_model_id\":\"MiniMax/MiniMax-M4\"}]}")) {
            mvc.perform(post("/api/v1/admin/channels/syncfixture/models").header("Authorization", token)
                    .contentType("application/json").content(batch))
                    .andExpect(status().isBadRequest());
        }
        mvc.perform(post("/api/v1/admin/channels/syncfixture/models/resync").param("model_id", "dashscope/no-such-model")
                .header("Authorization", token))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"));
        assertThat(hits.get()).isZero();
        assertThat(catalogJson()).isEqualTo(catalog);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_sync_diff", Integer.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_sync_snapshot", Integer.class)).isEqualTo(1);
    }

    @Test
    void connectionChangedWhileFetchingRejectsWritesFromTheOldSource() throws Exception {
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            Future<MvcResult> adding = gated(executor, () -> mvc.perform(post("/api/v1/admin/channels/syncfixture/models")
                    .header("Authorization", token).contentType("application/json")
                    .content("{\"models\":[{\"upstream_model_id\":\"MiniMax/MiniMax-M4\"}]}")).andReturn());
            MvcResult rejected = adding.get(20, TimeUnit.SECONDS);
            assertThat(rejected.getResponse().getStatus()).isEqualTo(400);
            assertThat(rejected.getResponse().getContentAsString(StandardCharsets.UTF_8)).contains("请重新同步");
            assertThat(catalogJson()).isEqualTo("[]");
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_sync_snapshot", Integer.class)).isZero();

            jdbc.update("UPDATE business_model_channel SET api_key_cipher=? WHERE id=?", cipher.encrypt("sk-fixture"), CHANNEL);
            add();
            String before = snapshots.find(MODEL).orElseThrow().toString();
            body.set(nativePayload(model("MiniMax/MiniMax-M4", "[\"TG\"]", 2000000, 262144)));
            Future<MvcResult> resyncing = gated(executor, () -> mvc.perform(post("/api/v1/admin/channels/syncfixture/models/resync")
                    .param("model_id", MODEL).header("Authorization", token)).andReturn());
            assertThat(resyncing.get(20, TimeUnit.SECONDS).getResponse().getStatus()).isEqualTo(400);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_sync_diff", Integer.class)).isZero();
            assertThat(snapshots.find(MODEL).orElseThrow().toString()).isEqualTo(before);
        } finally {
            executor.shutdownNow();
        }
    }

    @Test
    void resyncSkipsModelsWithoutDifferences() throws Exception {
        add();
        String single = mvc.perform(post("/api/v1/admin/channels/syncfixture/models/resync")
                        .param("model_id", MODEL).header("Authorization", token))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        assertThat(json.readTree(single).path("diffs").isEmpty()).isTrue();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_sync_diff", Integer.class)).isZero();

        String whole = mvc.perform(post("/api/v1/admin/channels/syncfixture/models/resync")
                        .header("Authorization", token))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        JsonNode result = json.readTree(whole);
        assertThat(result.path("diffs").isEmpty()).isTrue();
        assertThat(result.path("missing_models").isEmpty()).isTrue();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_sync_diff", Integer.class)).isZero();
    }

    @Test
    void channelWideResyncListsMissingModelsWithoutTouchingThem() throws Exception {
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "[\"TG\"]", 1000000, 131072) + ","
                + model("qwen-b", "[\"TG\"]", 32000, 8192)));
        mvc.perform(post("/api/v1/admin/channels/syncfixture/models").header("Authorization", token)
                .contentType("application/json")
                .content("{\"models\":[{\"upstream_model_id\":\"MiniMax/MiniMax-M4\"},{\"upstream_model_id\":\"qwen-b\"}]}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.added").value(2));
        mvc.perform(patch("/api/v1/admin/channels/syncfixture/models").param("model_id", "dashscope/qwen-b")
                .header("Authorization", token).contentType("application/json").content("{\"context_window\":16000}"))
                .andExpect(status().isOk());
        String missingBefore = snapshots.find("dashscope/qwen-b").orElseThrow().toString();
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "[\"TG\"]", 2000000, 131072)));

        JsonNode result = json.readTree(mvc.perform(post("/api/v1/admin/channels/syncfixture/models/resync")
                .header("Authorization", token)).andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertThat(result.path("diffs").size()).isEqualTo(1);
        assertThat(result.path("diffs").get(0).path("model_id").asText()).isEqualTo(MODEL);
        assertThat(result.path("missing_models").size()).isEqualTo(1);
        assertThat(result.path("missing_models").get(0).path("model_id").asText()).isEqualTo("dashscope/qwen-b");
        assertThat(result.path("missing_models").get(0).path("upstream_model_id").asText()).isEqualTo("qwen-b");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_sync_diff WHERE model_id='dashscope/qwen-b'",
                Integer.class)).isZero();

        confirm(result.path("diffs").get(0).path("id").asText(), "[\"context_window\"]");
        assertThat(snapshots.find(MODEL).orElseThrow().path("context_window").asLong()).isEqualTo(2000000);
        assertThat(snapshots.find("dashscope/qwen-b").orElseThrow().toString()).isEqualTo(missingBefore);

        mvc.perform(post("/api/v1/admin/channels/syncfixture/models/resync").param("model_id", "dashscope/qwen-b")
                .header("Authorization", token))
                .andExpect(status().isServiceUnavailable()).andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_sync_diff WHERE model_id='dashscope/qwen-b'",
                Integer.class)).isZero();
        assertThat(snapshots.find("dashscope/qwen-b").orElseThrow().toString()).isEqualTo(missingBefore);
    }

    @ParameterizedTest
    @ValueSource(strings = {"context_window|context_window", "context_window|max_output_tokens"})
    void concurrentConfirmsOfOneDiffTakeEffectOnce(String pair) throws Exception {
        add();
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "[\"TG\",\"Reasoning\",\"Unknown-Value\"]", 2000000, 262144)));
        String diffId = resync().path("id").asText();
        String[] fields = pair.split("\\|");
        List<MvcResult> results = whileChannelLocked("business_model_channel", List.of(
                () -> confirmResult(diffId, fields[0]), () -> confirmResult(diffId, fields[1])));

        assertThat(results.stream().map(r -> r.getResponse().getStatus()).toList()).containsExactlyInAnyOrder(200, 400);
        String winner = results.get(0).getResponse().getStatus() == 200 ? fields[0] : fields[1];
        var saved = snapshots.find(MODEL).orElseThrow();
        assertThat(saved.path("context_window").asLong()).isEqualTo("context_window".equals(winner) ? 2000000 : 1000000);
        assertThat(saved.path("max_output_tokens").asLong()).isEqualTo("max_output_tokens".equals(winner) ? 262144 : 131072);
        assertThat(jdbc.queryForObject("SELECT status FROM business_model_sync_diff WHERE id=?", String.class, diffId))
                .isEqualTo("applied");
        assertThat(confirmAudits(diffId)).isEqualTo(1);
    }

    @Test
    void confirmKeepsOperatorWindowCommittedWhileItWaitedForTheSnapshotRow() throws Exception {
        add();
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "[\"TG\",\"Reasoning\",\"Unknown-Value\"]", 2000000, 131072)));
        String diffId = resync().path("id").asText();
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try (Connection holder = DriverManager.getConnection(ItDatabase.dbUrl(), "uwork", "uwork")) {
            holder.setAutoCommit(false);
            try (Statement statement = holder.createStatement()) {
                statement.executeQuery("SELECT model_id FROM business_model_sync_snapshot WHERE model_id='" + MODEL + "' FOR UPDATE");
                Future<MvcResult> confirming = executor.submit(() -> confirmResult(diffId, "context_window"));
                awaitLockWaits("business_model_sync_snapshot", 1);
                statement.executeUpdate("UPDATE business_model_sync_snapshot SET operator_overrides="
                        + "JSON_OBJECT('max_output_tokens', 4096) WHERE model_id='" + MODEL + "'");
                holder.commit();
                assertThat(confirming.get(20, TimeUnit.SECONDS).getResponse().getStatus()).isEqualTo(200);
            }
        } finally {
            executor.shutdownNow();
        }
        var saved = snapshots.find(MODEL).orElseThrow();
        assertThat(saved.path("context_window").asLong()).isEqualTo(2000000);
        assertThat(saved.path("operator_overrides").path("max_output_tokens").asLong()).isEqualTo(4096);
        assertThat(confirmAudits(diffId)).isEqualTo(1);
    }

    @Test
    void confirmAndWindowPatchRacingForTheChannelLockBothSurvive() throws Exception {
        add();
        body.set(nativePayload(model("MiniMax/MiniMax-M4", "[\"TG\",\"Reasoning\",\"Unknown-Value\"]", 2000000, 131072)));
        String diffId = resync().path("id").asText();
        List<MvcResult> results = whileChannelLocked("business_model_channel", List.of(
                () -> confirmResult(diffId, "context_window"),
                () -> mvc.perform(patch("/api/v1/admin/channels/syncfixture/models").param("model_id", MODEL)
                        .header("Authorization", token).contentType("application/json")
                        .content("{\"context_window\":500000}")).andReturn()));

        assertThat(results.stream().map(r -> r.getResponse().getStatus()).toList()).containsExactly(200, 200);
        var saved = snapshots.find(MODEL).orElseThrow();
        assertThat(saved.path("context_window").asLong()).isEqualTo(2000000);
        assertThat(saved.path("operator_overrides").path("context_window").asLong()).isEqualTo(500000);
        assertThat(confirmAudits(diffId)).isEqualTo(1);
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(jsonPath("$[0].context_window").value(500000))
                .andExpect(jsonPath("$[0].field_sources.context_window").value("operator"));
    }

    /** 持有渠道行锁，等全部请求都在该锁上等待后再释放，使请求确实并发争用同一把锁。 */
    private List<MvcResult> whileChannelLocked(String table, List<Callable<MvcResult>> requests) throws Exception {
        ExecutorService executor = Executors.newFixedThreadPool(requests.size());
        try (Connection holder = DriverManager.getConnection(ItDatabase.dbUrl(), "uwork", "uwork")) {
            holder.setAutoCommit(false);
            try (Statement statement = holder.createStatement()) {
                statement.executeQuery("SELECT id FROM business_model_channel WHERE id='" + CHANNEL + "' FOR UPDATE");
                List<Future<MvcResult>> futures = new ArrayList<>();
                for (Callable<MvcResult> request : requests) futures.add(executor.submit(request));
                awaitLockWaits(table, requests.size());
                holder.commit();
                List<MvcResult> results = new ArrayList<>();
                for (Future<MvcResult> future : futures) results.add(future.get(20, TimeUnit.SECONDS));
                return results;
            }
        } finally {
            executor.shutdownNow();
        }
    }

    /**
     * 以 performance_schema 的行锁等待判定（本库、该表上的等待请求数），不靠固定睡眠碰时序；
     * 不用 information_schema.innodb_trx：其缓存在 100 毫秒内被反复读取时不刷新。
     */
    private void awaitLockWaits(String table, int expected) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        int waiting = 0;
        while (System.nanoTime() < deadline) {
            waiting = jdbc.queryForObject("SELECT COUNT(*) FROM performance_schema.data_lock_waits w"
                    + " JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID"
                    + " WHERE l.OBJECT_SCHEMA = DATABASE() AND l.OBJECT_NAME = ?", Integer.class, table);
            if (waiting >= expected) return;
            Thread.sleep(20);
        }
        fail("等待 " + table + " 行锁的请求数未达到 " + expected + "（实际 " + waiting + "）");
    }

    /** 上游请求挂在夹具闸门上时修改渠道密钥，再放行，模拟拉取期间渠道连接被运营修改。 */
    private Future<MvcResult> gated(ExecutorService executor, Callable<MvcResult> request) throws Exception {
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        gateEntered.set(entered);
        gateRelease.set(release);
        Future<MvcResult> future = executor.submit(request);
        assertThat(entered.await(15, TimeUnit.SECONDS)).isTrue();
        jdbc.update("UPDATE business_model_channel SET api_key_cipher=? WHERE id=?", cipher.encrypt("sk-rotated"), CHANNEL);
        gateRelease.set(null);
        release.countDown();
        return future;
    }

    MvcResult confirmResult(String id, String field) throws Exception {
        return mvc.perform(post("/api/v1/admin/model-sync-diffs/{id}/confirm", id).header("Authorization", token)
                .contentType("application/json").content("{\"fields\":[\"" + field + "\"]}")).andReturn();
    }

    Integer confirmAudits(String diffId) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM system_audit_event WHERE action='admin.channel.models.updated'"
                + " AND metadata LIKE ?", Integer.class, "%" + diffId + "%");
    }

    String catalogJson() {
        return jdbc.queryForObject("SELECT model_catalog FROM business_model_channel WHERE id=?", String.class, CHANNEL);
    }

    void add() throws Exception {
        mvc.perform(post("/api/v1/admin/channels/syncfixture/models").header("Authorization", token)
                .contentType("application/json").content("{\"models\":[{\"upstream_model_id\":\"MiniMax/MiniMax-M4\"}]}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.added").value(1));
    }

    void patchModel(String payload) throws Exception {
        patchModel(MODEL, payload);
    }

    void patchModel(String modelId, String payload) throws Exception {
        mvc.perform(patch("/api/v1/admin/channels/syncfixture/models").param("model_id", modelId)
                .header("Authorization", token).contentType("application/json").content(payload)).andExpect(status().isOk());
    }

    JsonNode resync() throws Exception {
        String response = mvc.perform(post("/api/v1/admin/channels/syncfixture/models/resync").param("model_id", MODEL)
                .header("Authorization", token)).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        JsonNode result = json.readTree(response);
        assertThat(result.path("missing_models").isEmpty()).isTrue();
        return result.path("diffs").get(0);
    }

    void confirm(String id, String fields) throws Exception {
        mvc.perform(post("/api/v1/admin/model-sync-diffs/{id}/confirm", id).header("Authorization", token)
                .contentType("application/json").content("{\"fields\":" + fields + "}")).andExpect(status().isOk());
    }

    /** 百炼原生 GET /api/v1/models 应答形态：output.total＋output.models[]，ID 字段为 model。 */
    static String nativePayload(String models) {
        int total = models.isEmpty() ? 0 : models.split("\\{\"model\":").length - 1;
        return "{\"output\":{\"total\":" + total + ",\"models\":[" + models + "]}}";
    }

    static String model(String id, String capabilities, Integer window, Integer output) {
        return "{\"model\":\"" + id + "\",\"capabilities\":" + capabilities
                + ",\"model_info\":{\"context_window\":" + window + ",\"max_output_tokens\":" + output
                + "},\"prices\":[{\"price\":1}]}";
    }

    static String embeddingModel(String id, String capabilities, Integer dimensions) {
        return "{\"model\":\"" + id + "\",\"capabilities\":" + capabilities
                + ",\"model_info\":{\"embedding_dimensions\":" + dimensions + "},\"prices\":[{\"price\":1}]}";
    }
}
