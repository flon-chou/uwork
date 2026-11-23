package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.gateway.ChannelAdminService;
import com.uwork.server.mail.DevLogMailSender;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.util.Map;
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
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 渠道模型同步、选择性批量添加与移除（US-PLT-05；真实 API/MySQL＋本地 HTTP 上游）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ChannelModelSyncIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String TEST_KEY = "sk-local-model-sync";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;
    @Autowired ChannelAdminService channelAdmin;

    String operatorToken;
    ModelListServer upstream;
    String channelId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_channel");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "channel-model-sync-op@example.com");
        upstream = new ModelListServer("{\"data\":[{\"id\":\"model-a\"}]}");
        channelId = createChannel("openai", "active", "[]");
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    @Test
    void syncReturnsCandidatesWithoutWritingCatalog() throws Exception {
        Timestamp before = channelAdmin.updatedAtOf(channelAdmin.find(channelId));

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.channel_id").value(channelId))
                .andExpect(jsonPath("$.synced_at").isString())
                .andExpect(jsonPath("$.candidates.length()").value(1))
                .andExpect(jsonPath("$.candidates[0].upstream_model_id").value("model-a"))
                .andExpect(jsonPath("$.candidates[0].already_added").value(false))
                .andReturn();

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
        assertThat(channelAdmin.find(channelId).status()).isEqualTo("active");
        assertThat(channelAdmin.updatedAtOf(channelAdmin.find(channelId))).isEqualTo(before);
        assertThat(upstream.hits.get()).isEqualTo(1);
        assertThat(upstream.method.get()).isEqualTo("GET");
        assertThat(upstream.authorization.get()).isEqualTo("Bearer " + TEST_KEY);
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(TEST_KEY, "api_key", "credential", "secret");
    }

    @Test
    void syncNormalizesDeduplicatesAndMarksExistingCandidates() throws Exception {
        String catalog = "[{\"model_id\":\"platform-existing\",\"upstream_model_id\":\"model-existing-upstream\"},"
                + "{\"model_id\":\"model-b\",\"upstream_model_id\":\"other-b\"}]";
        mvc.perform(patch("/api/v1/admin/channels/{id}", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_catalog\":" + catalog + "}"))
                .andExpect(status().isOk());
        String before = channelAdmin.find(channelId).modelCatalogJson();
        upstream.respond(200, "{\"data\":[{\"id\":\" model-a \",\"ignored\":true},"
                + "{\"id\":\"model-a\"},{\"id\":\"model-b\"},"
                + "{\"id\":\"model-existing-upstream\"}]}");

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.candidates.length()").value(3))
                .andExpect(jsonPath("$.candidates[0].upstream_model_id").value("model-a"))
                .andExpect(jsonPath("$.candidates[0].already_added").value(false))
                .andExpect(jsonPath("$.candidates[1].upstream_model_id").value("model-b"))
                .andExpect(jsonPath("$.candidates[1].already_added").value(true))
                .andExpect(jsonPath("$.candidates[2].upstream_model_id").value("model-existing-upstream"))
                .andExpect(jsonPath("$.candidates[2].already_added").value(true));

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo(before);
    }

    @ParameterizedTest
    @ValueSource(strings = {"anthropic", "future-protocol"})
    void unsupportedProtocolsReturnManualFallbackWithoutUpstreamCall(String protocol) throws Exception {
        jdbc.update(
                "UPDATE business_model_channel SET param_mapping = JSON_SET(param_mapping, '$.protocol', ?)"
                        + " WHERE id = ?",
                protocol,
                channelId);

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                .andExpect(jsonPath("$.manual_add_required").value(true))
                .andReturn();

        assertThat(result.getResponse().getContentAsString()).contains("手动添加").doesNotContain(TEST_KEY);
        assertThat(upstream.hits.get()).isZero();
        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
    }

    @Test
    void unsupportedProtocolKeepsManualAddFallback() throws Exception {
        jdbc.update(
                "UPDATE business_model_channel SET param_mapping = JSON_SET(param_mapping, '$.protocol', 'anthropic')"
                        + " WHERE id = ?",
                channelId);

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.manual_add_required").value(true));
        addModels(channelId,
                "{\"models\":[{\"model_id\":\"platform-a\",\"upstream_model_id\":\"model-a\"}]}");

        assertThat(upstream.hits.get()).isZero();
        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree(
                "[{\"model_id\":\"platform-a\",\"upstream_model_id\":\"model-a\"}]"));
    }

    @Test
    void syncRejectsNon2xxWithoutLeakingUpstreamBody() throws Exception {
        upstream.respond(503, "{\"error\":\"" + TEST_KEY + "\"}");

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_UPSTREAM_ERROR"))
                .andExpect(jsonPath("$.http_status").value(503))
                .andReturn();

        assertThat(result.getResponse().getContentAsString()).doesNotContain(TEST_KEY);
        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "{\"data\":[]}",
        "not-json",
        "{}",
        "{\"data\":{}}",
        "{\"data\":[{\"id\":123}]}",
        "{\"data\":[{\"id\":\" \"}]}"
    })
    void syncRejectsEmptyOrMalformedResponses(String responseBody) throws Exception {
        upstream.respond(200, responseBody);

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_UPSTREAM_ERROR"));

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
    }

    @Test
    void syncAndBatchAddDoNotEnableDisabledChannel() throws Exception {
        String disabledId = createChannel("openai", "disabled", "[]");

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", disabledId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        addModels(disabledId, "{\"models\":[{\"model_id\":\"platform-a\",\"upstream_model_id\":\"model-a\"}]}");

        assertThat(channelAdmin.find(disabledId).status()).isEqualTo("disabled");
        assertThat(storedCatalog(disabledId).size()).isEqualTo(1);
    }

    @Test
    void modelEndpointsRequireOperator() throws Exception {
        String userToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "channel-model-sync-user@example.com");
        String batch = "{\"models\":[{\"model_id\":\"platform-a\",\"upstream_model_id\":\"model-a\"}]}";

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(userToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch))
                .andExpect(status().isForbidden());
        mvc.perform(delete("/api/v1/admin/channels/{id}/models/{model_id}", channelId, "platform-a")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId))
                .andExpect(status().isUnauthorized());

        assertThat(upstream.hits.get()).isZero();
        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
        assertThat(auditCount("admin.channel.models.added")).isZero();
        assertThat(auditCount("admin.channel.models.removed")).isZero();
    }

    @Test
    void batchAddIsIdempotentByModelAndUpstreamIdentifiers() throws Exception {
        addModels(channelId,
                "{\"models\":[{\"model_id\":\"platform-existing\",\"upstream_model_id\":\"upstream-existing\"}]}");
        jdbc.update("DELETE FROM system_audit_event");
        String batch = "{\"models\":["
                + "{\"model_id\":\"platform-a\",\"upstream_model_id\":\"upstream-a\"},"
                + "{\"model_id\":\"platform-existing\",\"upstream_model_id\":\"upstream-new\"},"
                + "{\"model_id\":\"platform-new\",\"upstream_model_id\":\"upstream-existing\"},"
                + "{\"model_id\":\"platform-a\",\"upstream_model_id\":\"upstream-duplicate\"},"
                + "{\"model_id\":\"platform-duplicate\",\"upstream_model_id\":\"upstream-a\"}]}";

        mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.channel_id").value(channelId))
                .andExpect(jsonPath("$.added").value(1))
                .andExpect(jsonPath("$.skipped").value(4));

        JsonNode expected = JSON.readTree("[{\"model_id\":\"platform-existing\","
                + "\"upstream_model_id\":\"upstream-existing\"},"
                + "{\"model_id\":\"platform-a\",\"upstream_model_id\":\"upstream-a\"}]");
        assertThat(storedCatalog(channelId)).isEqualTo(expected);
        assertThat(auditCount("admin.channel.models.added")).isEqualTo(1);
        assertThat(auditMetadata("admin.channel.models.added"))
                .doesNotContain(TEST_KEY, "api_key", "cipher");
        Map<String, Object> addedAudit = jdbc.queryForMap(
                "SELECT actor_type, subject_id FROM system_audit_event"
                        + " WHERE action = 'admin.channel.models.added'");
        assertThat(addedAudit.get("actor_type")).isEqualTo("operator");
        assertThat(addedAudit.get("subject_id")).isEqualTo(channelId);
        Timestamp beforeRepeat = channelAdmin.updatedAtOf(channelAdmin.find(channelId));

        mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.added").value(0))
                .andExpect(jsonPath("$.skipped").value(5));

        assertThat(storedCatalog(channelId)).isEqualTo(expected);
        assertThat(channelAdmin.updatedAtOf(channelAdmin.find(channelId))).isEqualTo(beforeRepeat);
        assertThat(auditCount("admin.channel.models.added")).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "{\"models\":[]}",
        "{\"models\":null}",
        "{\"models\":[{\"model_id\":\"valid\",\"upstream_model_id\":\"up\"},"
                + "{\"model_id\":123,\"upstream_model_id\":\"bad\"}]}",
        "{\"models\":[{\"model_id\":\"valid\",\"upstream_model_id\":\"up\"},"
                + "{\"model_id\":\"blank\",\"upstream_model_id\":\" \"}]}"
    })
    void batchRejectsInvalidRequestsWithoutPartialWrite(String body) throws Exception {
        mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest());

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
        assertThat(auditCount("admin.channel.models.added")).isZero();
    }

    @Test
    void removeLastModelWritesAuditAndWarnsAboutRouting() throws Exception {
        addModels(channelId,
                "{\"models\":[{\"model_id\":\"platform-a\",\"upstream_model_id\":\"model-a\"}]}");
        jdbc.update("DELETE FROM system_audit_event");

        MvcResult result = mvc.perform(delete("/api/v1/admin/channels/{id}/models/{model_id}",
                        channelId, "platform-a")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.channel_id").value(channelId))
                .andExpect(jsonPath("$.model_id").value("platform-a"))
                .andExpect(jsonPath("$.remaining_models").value(0))
                .andExpect(jsonPath("$.routing_enabled").value(false))
                .andReturn();

        assertThat(result.getResponse().getContentAsString()).contains("不再参与路由").doesNotContain(TEST_KEY);
        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
        assertThat(channelAdmin.find(channelId).status()).isEqualTo("active");
        assertThat(auditCount("admin.channel.models.removed")).isEqualTo(1);
        Map<String, Object> audit = jdbc.queryForMap(
                "SELECT actor_type, subject_id FROM system_audit_event"
                        + " WHERE action = 'admin.channel.models.removed'");
        assertThat(audit.get("actor_type")).isEqualTo("operator");
        assertThat(audit.get("subject_id")).isEqualTo(channelId);
        assertThat(auditMetadata("admin.channel.models.removed"))
                .contains("platform-a")
                .doesNotContain(TEST_KEY, "api_key", "cipher");
    }

    @Test
    void removeMissingModelReturns404WithoutAudit() throws Exception {
        mvc.perform(delete("/api/v1/admin/channels/{id}/models/{model_id}", channelId, "missing")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"));

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
        assertThat(auditCount("admin.channel.models.removed")).isZero();
    }

    @Test
    void removeOneOfSeveralModelsKeepsRouting() throws Exception {
        addModels(channelId, "{\"models\":["
                + "{\"model_id\":\"platform-a\",\"upstream_model_id\":\"model-a\"},"
                + "{\"model_id\":\"platform-b\",\"upstream_model_id\":\"model-b\"}]}");
        jdbc.update("DELETE FROM system_audit_event");

        mvc.perform(delete("/api/v1/admin/channels/{id}/models/{model_id}", channelId, "platform-a")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.remaining_models").value(1))
                .andExpect(jsonPath("$.routing_enabled").value(true))
                .andExpect(jsonPath("$.warning").doesNotExist());

        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree(
                "[{\"model_id\":\"platform-b\",\"upstream_model_id\":\"model-b\"}]"));
        assertThat(auditCount("admin.channel.models.removed")).isEqualTo(1);
    }

    private void addModels(String id, String body) throws Exception {
        mvc.perform(post("/api/v1/admin/channels/{id}/models", id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());
    }

    private JsonNode storedCatalog(String id) {
        return JSON.readTree(channelAdmin.find(id).modelCatalogJson());
    }

    private Integer auditCount(String action) {
        return jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = ?", Integer.class, action);
    }

    private String auditMetadata(String action) {
        return jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event WHERE action = ?", String.class, action);
    }

    private String createChannel(String protocol, String status, String catalogJson) throws Exception {
        String body = "{"
                + "\"name\":\"sync-channel\","
                + "\"provider\":\"deepseek\","
                + "\"base_url\":\"http://127.0.0.1:" + upstream.port() + "/v1/\","
                + "\"api_key\":\"" + TEST_KEY + "\","
                + "\"priority\":0,\"weight\":1,"
                + "\"retry_policy\":{\"max_retries\":1,\"timeout_ms\":2000},"
                + "\"param_mapping\":{\"passthrough_fields\":[\"model\"],\"protocol\":\""
                + protocol + "\"},"
                + "\"model_catalog\":" + catalogJson + ","
                + "\"status\":\"" + status + "\"}";
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("id").asText();
    }

    /** 本地模型列表夹具：只监听回环地址，响应内容可由每个用例精确替换。 */
    private static final class ModelListServer {
        private final HttpServer server;
        private final AtomicInteger hits = new AtomicInteger();
        private final AtomicReference<String> method = new AtomicReference<>();
        private final AtomicReference<String> authorization = new AtomicReference<>();
        private volatile int responseStatus = 200;
        private volatile String responseBody;

        private ModelListServer(String responseBody) throws IOException {
            this.responseBody = responseBody;
            server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/v1/models", exchange -> {
                hits.incrementAndGet();
                method.set(exchange.getRequestMethod());
                authorization.set(exchange.getRequestHeaders().getFirst("Authorization"));
                byte[] body = this.responseBody.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(responseStatus, body.length);
                exchange.getResponseBody().write(body);
                exchange.close();
            });
            server.start();
        }

        private int port() {
            return server.getAddress().getPort();
        }

        private void respond(int status, String body) {
            responseStatus = status;
            responseBody = body;
        }

        private void stop() {
            server.stop(0);
        }
    }
}
