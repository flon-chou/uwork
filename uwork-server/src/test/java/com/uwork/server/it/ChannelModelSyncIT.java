package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.modelgateway.channel.service.ChannelAdminService;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.modelgateway.channel.service.ChannelModelSyncService;
import com.uwork.server.it.support.GatewayProvision;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Collectors;
import jakarta.servlet.ServletException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 渠道模型同步、选择性批量添加与移除（US-PLT-05；真实 API/MySQL＋本地 HTTP 上游）。
 * 平台模型 ID 由服务端按「供应商标识/上游模型 ID」生成（ADR-028）：添加请求不受理 model_id，
 * 幂等身份是上游模型 ID。
 * 按模型寻址的用例走 RANDOM_PORT＋JDK HttpClient：查询参数与路径的 URI 解码由容器完成，MockMvc 覆盖不到。
 */
@Tag("it")
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "uwork.channel-model-sync.body-read-timeout-ms=1000")
@AutoConfigureMockMvc
class ChannelModelSyncIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String TEST_KEY = "sk-local-model-sync";
    /** 测试渠道的供应商标识：平台模型 ID 由服务端生成为「供应商标识/上游模型 ID」（ADR-028）。 */
    private static final String PROVIDER = "deepseek";
    private static final HttpClient CLIENT = HttpClient.newHttpClient();

    @LocalServerPort int port;

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ChannelAdminService channelAdmin;
    @Autowired ChannelKeyCipher cipher;
    @Autowired ChannelModelSyncService syncService;

    String operatorToken;
    ModelListServer upstream;
    String channelId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_channel");
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        upstream = new ModelListServer("{\"data\":[{\"id\":\"model-a\"}]}");
        channelId = createChannel(PROVIDER, "openai", "active", "[]");
        upstream.hits.set(0);
    }

    @AfterEach
    void teardown() throws Exception {
        jdbc.update("DROP TRIGGER IF EXISTS channel_model_update_delay");
        jdbc.update("DROP TRIGGER IF EXISTS channel_model_audit_fail");
        if (upstream != null) {
            upstream.stop();
        }
    }

    @Test
    void syncReturnsCandidatesWithoutWritingCatalog() throws Exception {
        Timestamp before = channelAdmin.find(channelId).updatedAt();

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
        assertThat(channelAdmin.find(channelId).updatedAt()).isEqualTo(before);
        assertThat(upstream.hits.get()).isEqualTo(1);
        assertThat(syncService.activeBodyDeadlines()).isZero();
        assertThat(upstream.method.get()).isEqualTo("GET");
        assertThat(upstream.authorization.get()).isEqualTo("Bearer " + TEST_KEY);
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(TEST_KEY, "api_key", "credential", "secret");
        assertThat(auditCount("admin.channel.models.sync")).isEqualTo(1);
        JsonNode syncAudit = JSON.readTree(auditMetadata("admin.channel.models.sync"));
        assertThat(syncAudit.path("after").path("ok").asBoolean()).isTrue();
        assertThat(syncAudit.path("after").path("candidate_count").asInt()).isEqualTo(1);
        assertThat(auditMetadata("admin.channel.models.sync"))
                .doesNotContain(TEST_KEY, "api_key", "cipher", "response_body", "model-a");
    }

    @Test
    void syncNormalizesDeduplicatesAndMarksExistingCandidates() throws Exception {
        addModels(channelId, entries("model-b", "model-existing-upstream"));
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
                .andExpect(jsonPath("$.candidates[2].already_added").value(true))
                // 一个上游模型 ID 只对应一个平台模型 ID：候选不再携带平台映射清单
                .andExpect(jsonPath("$.candidates[0].model_ids").doesNotExist());

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo(before);
    }

    @Test
    void unsupportedProtocolReturnsManualFallbackWithoutUpstreamCall() throws Exception {
        jdbc.update(
                "UPDATE business_model_channel SET custom_protocol = ? WHERE id = ?",
                "anthropic",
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
        assertThat(auditCount("admin.channel.models.sync_failed")).isEqualTo(1);
        assertThat(auditMetadata("admin.channel.models.sync_failed"))
                .doesNotContain(TEST_KEY, "api_key", "cipher", "anthropic");
    }

    @Test
    void unsupportedProtocolKeepsManualAddFallback() throws Exception {
        jdbc.update(
                "UPDATE business_model_channel SET custom_protocol = 'anthropic' WHERE id = ?",
                channelId);

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.manual_add_required").value(true));
        addModels(channelId, entries("model-a"));

        assertThat(upstream.hits.get()).isZero();
        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree(
                "[" + stored(PROVIDER + "/model-a", "model-a", null) + "]"));
    }

    @Test
    void syncRejectsNon2xxWithoutLeakingUpstreamBody() throws Exception {
        upstream.respond(503, "{\"error\":\"" + TEST_KEY + "\"}");

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(503))
                .andReturn();

        assertThat(result.getResponse().getContentAsString()).doesNotContain(TEST_KEY);
        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
        assertThat(auditCount("admin.channel.models.sync_failed")).isEqualTo(1);
        JsonNode failureAudit = JSON.readTree(auditMetadata("admin.channel.models.sync_failed"));
        assertThat(failureAudit.path("after").path("ok").asBoolean()).isFalse();
        assertThat(failureAudit.path("after").path("http_status").asInt()).isEqualTo(503);
        assertThat(auditMetadata("admin.channel.models.sync_failed"))
                .doesNotContain(TEST_KEY, "api_key", "cipher", "response_body");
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
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(200));

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
    }

    @Test
    void syncNetworkFailureReturns503WithNoResponseStatus() throws Exception {
        upstream.stop();

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(-1))
                .andReturn();

        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(TEST_KEY, "ConnectException", "127.0.0.1");
        JsonNode failureAudit = JSON.readTree(auditMetadata("admin.channel.models.sync_failed"));
        assertThat(failureAudit.path("after").path("http_status").asInt()).isEqualTo(-1);
    }

    @Test
    void syncStalledBodyReturns503WithinDeadlineWithoutLeakingTasksOrThreads() throws Exception {
        upstream.stall();
        long baselineBodyDeadlines = syncService.activeBodyDeadlines();
        Set<Thread> baselineDeadlineThreads = bodyDeadlineThreads();
        ExecutorService executor = Executors.newSingleThreadExecutor(task -> {
            Thread thread = new Thread(task, "channel-model-sync-it-request");
            thread.setDaemon(true);
            return thread;
        });
        Future<MvcResult> request = executor.submit(() -> mvc.perform(
                        post("/api/v1/admin/channels/{id}/models/sync", channelId)
                                .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andReturn());
        long started = System.nanoTime();
        try {
            assertThat(upstream.bodyStarted.await(5, TimeUnit.SECONDS)).isTrue();
            MvcResult result;
            try {
                result = request.get(5, TimeUnit.SECONDS);
            } catch (TimeoutException e) {
                throw new AssertionError("响应头之后的停滞响应体未在总有界时间内返回", e);
            }
            assertThat((System.nanoTime() - started) / 1_000_000).isLessThan(5_000);
            assertThat(result.getResponse().getStatus()).isEqualTo(503);
            assertThat(result.getResponse().getContentAsString())
                    .contains("GATEWAY_CHANNEL_UNAVAILABLE")
                    .contains("\"http_status\":200")
                    .doesNotContain(TEST_KEY, "127.0.0.1", "IOException");
            assertThat(upstream.releaseBody.getCount()).isEqualTo(1);
            assertThat(syncService.activeBodyDeadlines()).isEqualTo(baselineBodyDeadlines);
            assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
            JsonNode failureAudit = JSON.readTree(auditMetadata("admin.channel.models.sync_failed"));
            assertThat(failureAudit.path("after").path("http_status").asInt()).isEqualTo(200);
        } finally {
            upstream.releaseBody.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(5, TimeUnit.SECONDS)).isTrue();
            Set<Thread> remainingDeadlineThreads = bodyDeadlineThreads();
            for (Thread thread : remainingDeadlineThreads) {
                if (!baselineDeadlineThreads.contains(thread)) {
                    thread.join(2_000);
                }
            }
            Set<Thread> unexpectedDeadlineThreads = bodyDeadlineThreads().stream()
                    .filter(thread -> !baselineDeadlineThreads.contains(thread))
                    .collect(Collectors.toSet());
            assertThat(unexpectedDeadlineThreads).isEmpty();
        }
    }

    @Test
    void syncOversizeBodyReturns503WithoutReadingUnboundedResponse() throws Exception {
        upstream.respond(200, "{\"data\":[{\"id\":\"model-a\"}],\"padding\":\""
                + "x".repeat(1_048_577) + "\"}");

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(200));

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
    }

    @Test
    void syncTooManyCandidatesReturns503() throws Exception {
        upstream.respond(200, "{\"data\":["
                + "{\"id\":\"model-0\"},".repeat(1_000)
                + "{\"id\":\"model-1000\"}]}");

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(200));
    }

    @Test
    void syncOversizeIdentifierReturns503() throws Exception {
        upstream.respond(200, "{\"data\":[{\"id\":\""
                + "m".repeat(513) + "\"}]}");

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(200))
                .andReturn();

        assertThat(result.getResponse().getContentAsString()).doesNotContain("mmm");
    }

    @Test
    void syncMalformedStoredKeyReturnsGeneric502WithoutLeakOrUpstreamCall() throws Exception {
        String marker = "sk-stored-malformed-secret";
        jdbc.update(
                "UPDATE business_model_channel SET api_key_cipher = ? WHERE id = ?",
                cipher.encrypt(marker + "\r\nX-Injected: yes"),
                channelId);

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(-1))
                .andReturn();

        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(marker, "X-Injected", "IllegalArgumentException", "invalid header");
        assertThat(upstream.hits.get()).isZero();
        assertThat(auditMetadata("admin.channel.models.sync_failed"))
                .doesNotContain(marker, "X-Injected", "api_key", "cipher");
    }

    @Test
    void syncMalformedStoredUrlReturnsGeneric502WithoutLeak() throws Exception {
        String marker = "stored-url-secret";
        jdbc.update(
                "UPDATE business_model_channel SET custom_base_url = ? WHERE id = ?",
                "https://user:" + marker + "@127.0.0.1:" + upstream.port() + "/v1?token=" + marker,
                channelId);

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(-1))
                .andReturn();

        assertThat(result.getResponse().getContentAsString()).doesNotContain(marker, "userinfo");
        assertThat(upstream.hits.get()).isZero();
    }

    @Test
    void storedBlockedMetadataUrlIsRejectedWithoutUpstreamCall() throws Exception {
        jdbc.update("UPDATE business_model_channel SET custom_base_url = ? WHERE id = ?",
                "http://169.254.169.254/latest/meta-data", channelId);

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                .andExpect(jsonPath("$.http_status").value(-1))
                .andReturn();
        assertThat(upstream.hits.get()).isZero();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("169.254.169.254", TEST_KEY);
    }

    @Test
    void baseUrlChangeWithNewKeyUsesOnlyNewCredentialAtNewOrigin() throws Exception {
        ModelListServer replacement = new ModelListServer("{\"data\":[{\"id\":\"replacement-model\"}]}");
        try {
            String newKey = "sk-new-origin-key";
            mvc.perform(patch("/api/v1/admin/channels/{id}", channelId)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"custom_base_url\":\"http://127.0.0.1:" + replacement.port()
                                    + "/v1\",\"api_key\":\"" + newKey + "\"}"))
                    .andExpect(status().isOk())
                    .andExpect(result -> assertThat(result.getResponse().getContentAsString())
                            .doesNotContain(TEST_KEY, newKey));

            mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.candidates[0].upstream_model_id").value("replacement-model"));

            assertThat(replacement.hits.get()).isEqualTo(1);
            assertThat(replacement.authorization.get()).isEqualTo("Bearer " + newKey);
            assertThat(replacement.authorization.get()).doesNotContain(TEST_KEY);
            assertThat(upstream.hits.get()).isZero();
            assertThat(channelAdmin.decryptKey(channelAdmin.find(channelId))).isEqualTo(newKey);
        } finally {
            replacement.stop();
        }
    }

    @Test
    void syncAndBatchAddDoNotEnableDisabledChannel() throws Exception {
        // 渠道与供应商一对一：第二个渠道须换一个供应商标识，平台模型 ID 随之前缀不同
        String disabledId = createChannel("moonshot", "openai", "disabled", "[]");

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", disabledId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        addModels(disabledId, entries("model-a"));

        assertThat(channelAdmin.find(disabledId).status()).isEqualTo("disabled");
        assertThat(storedCatalog(disabledId)).isEqualTo(JSON.readTree(
                "[" + stored("moonshot/model-a", "model-a", null) + "]"));
    }

    @Test
    void modelEndpointsRequireOperator() throws Exception {
        String userToken = GatewayProvision.seedAccountAndLogin(
                mvc, jdbc, "channel-model-sync-user@example.com");
        String batch = batch(entries("model-a"));

        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(userToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch))
                .andExpect(status().isForbidden());
        mvc.perform(deleteModel("platform-a")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isForbidden());
        mvc.perform(patchModel("platform-a")
                        .header("Authorization", ItAccounts.bearer(userToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"upstream_model_id\":\"upstream-a\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId))
                .andExpect(status().isUnauthorized());

        assertThat(upstream.hits.get()).isZero();
        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
        assertThat(auditCount("admin.channel.models.added")).isZero();
        assertThat(auditCount("admin.channel.models.removed")).isZero();
    }

    @Test
    void batchAddIsIdempotentByUpstreamModelId() throws Exception {
        addModels(channelId, entries("upstream-existing"));
        jdbc.update("DELETE FROM system_audit_event");
        String batch = batch(entries(
                "upstream-a", "upstream-existing", "upstream-new", "upstream-a", "upstream-last"));

        mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.channel_id").value(channelId))
                .andExpect(jsonPath("$.added").value(3))
                .andExpect(jsonPath("$.skipped").value(2));

        JsonNode expected = JSON.readTree("[" + stored(PROVIDER + "/upstream-existing", "upstream-existing", null)
                + "," + stored(PROVIDER + "/upstream-a", "upstream-a", null)
                + "," + stored(PROVIDER + "/upstream-new", "upstream-new", null)
                + "," + stored(PROVIDER + "/upstream-last", "upstream-last", null) + "]");
        assertThat(storedCatalog(channelId)).isEqualTo(expected);
        assertThat(auditCount("admin.channel.models.added")).isEqualTo(1);
        assertThat(auditMetadata("admin.channel.models.added"))
                .doesNotContain(TEST_KEY, "api_key", "cipher");
        Map<String, Object> addedAudit = jdbc.queryForMap(
                "SELECT actor_type, subject_id FROM system_audit_event"
                        + " WHERE action = 'admin.channel.models.added'");
        assertThat(addedAudit.get("actor_type")).isEqualTo("operator");
        assertThat(addedAudit.get("subject_id")).isEqualTo(channelId);
        Timestamp beforeRepeat = channelAdmin.find(channelId).updatedAt();

        mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.added").value(0))
                .andExpect(jsonPath("$.skipped").value(5));

        assertThat(storedCatalog(channelId)).isEqualTo(expected);
        assertThat(channelAdmin.find(channelId).updatedAt()).isEqualTo(beforeRepeat);
        assertThat(auditCount("admin.channel.models.added")).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "{\"models\":[]}",
        "{\"models\":null}",
        "{\"models\":[{\"upstream_model_id\":\"up\"},{\"upstream_model_id\":123}]}",
        "{\"models\":[{\"upstream_model_id\":\"up\"},{\"upstream_model_id\":\" \"}]}",
        "{\"models\":[{\"upstream_model_id\":\"up\",\"capabilities\":[\"bogus\"]}]}",
        "{\"models\":[{\"upstream_model_id\":\"up\",\"capabilities\":[\"thinking\",1]}]}",
        "{\"models\":[{\"upstream_model_id\":\"up\"},{\"model_id\":\"platform-a\",\"upstream_model_id\":\"a\"}]}"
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

    /** 取消「关联已有平台模型」：添加请求携带 model_id 按严格校验拒收，不留兼容。 */
    @Test
    void carryingModelIdIsRejectedAsUnknownField() throws Exception {
        mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"model_id\":\"deepseek/model-a\","
                                + "\"upstream_model_id\":\"model-a\"}]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.trace_id").exists());

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
        assertThat(auditCount("admin.channel.models.added")).isZero();
    }

    /** 生成后的平台模型 ID 超过列宽 96：400 标准错误体并提示原因，不截断、不落库。 */
    @Test
    void overLongGeneratedModelIdIsRejectedWithReason() throws Exception {
        // "deepseek/" 占 9 字符：87 字符的上游 ID 恰好到 96，88 字符即超限
        addModels(channelId, entries("u".repeat(87)));
        MvcResult rejected = mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(entry("v".repeat(88), null) + "," + entry("w", null))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.detail").value(
                        "平台模型 ID 超过长度上限 96（供应商标识 + \"/\" + 上游模型 ID 共 97 字符），"
                                + "请缩短上游模型 ID"))
                .andExpect(jsonPath("$.trace_id").exists())
                .andReturn();

        assertThat(rejected.getResponse().getContentAsString()).doesNotContain("v".repeat(20));
        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree(
                "[" + stored(PROVIDER + "/" + "u".repeat(87), "u".repeat(87), null) + "]"));
    }

    /** 平台模型 ID 创建后只读：改上游 ID 后平台 ID 不变；同一上游 ID 重复添加仍按已添加跳过。 */
    @Test
    void renamedUpstreamStaysAddedAndKeepsItsPlatformModelId() throws Exception {
        addModels(channelId, entries("model-a"));
        mvc.perform(patchModel(PROVIDER + "/model-a")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"upstream_model_id\":\"upstream-renamed\"}"))
                .andExpect(status().isOk());

        mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(entries("upstream-renamed"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.added").value(0))
                .andExpect(jsonPath("$.skipped").value(1));
        // 原上游 ID 再加会落到已被占用的平台模型 ID 上：拒绝并说明占用者，不顶替、不合并
        MvcResult occupied = mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(entries("model-a"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value("平台模型 ID 已被渠道内另一模型占用："
                        + PROVIDER + "/model-a（上游模型 ID upstream-renamed），请先移除该模型"))
                .andReturn();

        assertThat(occupied.getResponse().getContentAsString()).doesNotContain(TEST_KEY);
        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree(
                "[" + stored(PROVIDER + "/model-a", "upstream-renamed", null) + "]"));
    }

    // —— 以下经真实嵌入式 Tomcat：平台模型 ID 由服务端生成，含多段斜杠的新 ID 可完整寻址 ——

    @ParameterizedTest
    @ValueSource(strings = {"model-a", "MiniMax/MiniMax-M4", "dashscope/MiniMax/MiniMax-M4"})
    void addedModelIdIsProviderPrefixedAndAddressableByQueryParam(String upstream) throws Exception {
        String modelId = PROVIDER + "/" + upstream;
        HttpResponse<String> added = http("POST", modelsPath(), batch(entries(upstream)));
        assertThat(added.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(added.body()).path("added").asInt()).isEqualTo(1);
        assertThat(storedCatalog(channelId))
                .isEqualTo(JSON.readTree("[" + stored(modelId, upstream, null) + "]"));

        String addressed = modelsPath() + "?model_id=" + URLEncoder.encode(modelId, StandardCharsets.UTF_8);

        HttpResponse<String> tagged = http("PATCH", addressed, "{\"capabilities\":[\"thinking\",\"text\"]}");
        assertThat(tagged.statusCode()).isEqualTo(200);
        assertThat(storedCatalog(channelId))
                .isEqualTo(JSON.readTree("[" + stored(modelId, upstream, "[\"text\",\"thinking\"]") + "]"));

        HttpResponse<String> renamed = http("PATCH", addressed, "{\"upstream_model_id\":\"upstream-renamed\"}");
        assertThat(renamed.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(renamed.body()).path("model_catalog").get(0).path("model_id").asText())
                .isEqualTo(modelId);
        assertThat(storedCatalog(channelId))
                .isEqualTo(JSON.readTree("[" + stored(modelId, "upstream-renamed", "[\"text\",\"thinking\"]") + "]"));

        // 新 ID 的默认设置接口同样按查询参数寻址（先给快照支持档位，默认档须属支持档位）
        jdbc.update("UPDATE business_model_sync_snapshot SET thinking_levels = ? WHERE model_id = ?",
                "[\"low\",\"medium\",\"high\",\"xhigh\",\"max\"]", modelId);
        HttpResponse<String> defaults = http("PUT", "/api/v1/admin/models/defaults?model_id="
                + URLEncoder.encode(modelId, StandardCharsets.UTF_8),
                "{\"is_available\":true,\"default_level\":\"high\"}");
        assertThat(defaults.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(defaults.body()).path("model_id").asText()).isEqualTo(modelId);
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id = ?",
                String.class, modelId)).isEqualTo("high");

        HttpResponse<String> removed = http("DELETE", addressed, null);
        assertThat(removed.statusCode()).isEqualTo(200);
        JsonNode result = JSON.readTree(removed.body());
        assertThat(result.path("channel_id").asText()).isEqualTo(channelId);
        assertThat(result.path("model_id").asText()).isEqualTo(modelId);
        assertThat(result.path("remaining_models").asInt()).isZero();
        assertThat(result.path("routing_enabled").asBoolean()).isFalse();
        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree("[]"));
    }

    @Test
    void upstreamIdCanBeEditedButModelIdIsNotAcceptedInTheBody() throws Exception {
        String modelId = PROVIDER + "/upstream-a";
        addModels(channelId, entries("upstream-a"));

        mvc.perform(patchModel(modelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"upstream_model_id\":\"upstream-renamed\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.model_catalog[0].model_id").value(modelId))
                .andExpect(jsonPath("$.model_catalog[0].upstream_model_id").value("upstream-renamed"));
        JsonNode before = storedCatalog(channelId);

        mvc.perform(patchModel(modelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/upstream-b\",\"upstream_model_id\":\"upstream-b\"}"))
                .andExpect(status().isBadRequest());
        assertThat(storedCatalog(channelId)).isEqualTo(before);
        assertThat(auditCount("admin.channel.models.updated")).isEqualTo(1);
        assertThat(auditMetadata("admin.channel.models.updated"))
                .contains(modelId)
                .doesNotContain(TEST_KEY, "api_key", "cipher");
    }

    @Test
    void capabilitiesCanBeGivenWhenAddedAndAnnotatedOrClearedLater() throws Exception {
        String modelId = PROVIDER + "/upstream-a";
        addModels(channelId, entry("upstream-a", "[\"thinking\"]"));
        assertThat(storedCatalog(channelId))
                .isEqualTo(JSON.readTree("[" + stored(modelId, "upstream-a", "[\"thinking\"]") + "]"));

        mvc.perform(patchModel(modelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"capabilities\":[\"thinking\",\"vision\",\"text\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.model_catalog[0].upstream_model_id").value("upstream-a"))
                .andExpect(jsonPath("$.model_catalog[0].capabilities.length()").value(3))
                .andExpect(jsonPath("$.model_catalog[0].capabilities[0]").value("text"))
                .andExpect(jsonPath("$.model_catalog[0].capabilities[1]").value("thinking"))
                .andExpect(jsonPath("$.model_catalog[0].capabilities[2]").value("vision"));
        assertThat(auditMetadata("admin.channel.models.updated"))
                .contains("\"after_capabilities\": [\"text\", \"thinking\", \"vision\"]");

        mvc.perform(patchModel(modelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"capabilities\":[]}"))
                .andExpect(status().isOk());
        assertThat(storedCatalog(channelId).get(0).has("capabilities")).isFalse();

        mvc.perform(patchModel(modelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"capabilities\":[\"bogus\"]}"))
                .andExpect(status().isBadRequest());
        mvc.perform(patchModel(modelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isBadRequest());
        assertThat(storedCatalog(channelId).get(0).has("capabilities")).isFalse();
    }

    @Test
    void removeLastModelWritesAuditAndWarnsAboutRouting() throws Exception {
        String modelId = PROVIDER + "/model-a";
        addModels(channelId, entries("model-a"));
        jdbc.update("DELETE FROM system_audit_event");

        MvcResult result = mvc.perform(deleteModel(modelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.channel_id").value(channelId))
                .andExpect(jsonPath("$.model_id").value(modelId))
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
                .contains(modelId)
                .doesNotContain(TEST_KEY, "api_key", "cipher");
    }

    @Test
    void removeMissingModelReturns404WithoutAudit() throws Exception {
        mvc.perform(deleteModel("missing")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"));

        assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
        assertThat(auditCount("admin.channel.models.removed")).isZero();
    }

    @Test
    void removeOneOfSeveralModelsKeepsRouting() throws Exception {
        addModels(channelId, entries("model-a", "model-b"));
        jdbc.update("DELETE FROM system_audit_event");

        mvc.perform(deleteModel(PROVIDER + "/model-a")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.remaining_models").value(1))
                .andExpect(jsonPath("$.routing_enabled").value(true))
                .andExpect(jsonPath("$.warning").doesNotExist());

        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree(
                "[" + stored(PROVIDER + "/model-b", "model-b", null) + "]"));
        assertThat(auditCount("admin.channel.models.removed")).isEqualTo(1);
    }

    // —— 以下按模型寻址的异常路径走真实嵌入式容器：缺失/空白 400、不存在 404、旧路径形态不再生效 ——

    @ParameterizedTest
    @ValueSource(strings = {"", "model_id=", "model_id=%20", "model_id=%09"})
    void missingOrBlankModelIdReturns400ProblemDetailWithoutTouchingCatalog(String rawQuery)
            throws Exception {
        addModels(channelId, entries("platform-a"));
        JsonNode before = storedCatalog(channelId);
        String path = modelsPath() + (rawQuery.isEmpty() ? "" : "?" + rawQuery);

        HttpResponse<String> patched = http("PATCH", path, "{\"capabilities\":[\"text\"]}");
        HttpResponse<String> deleted = http("DELETE", path, null);

        for (HttpResponse<String> response : List.of(patched, deleted)) {
            assertThat(response.statusCode()).isEqualTo(400);
            JsonNode problem = JSON.readTree(response.body());
            assertThat(problem.path("status").asInt()).isEqualTo(400);
            assertThat(problem.path("detail").asText()).isEqualTo("model_id 必须是非空字符串");
            assertThat(problem.path("trace_id").asText()).isNotBlank();
        }
        assertThat(storedCatalog(channelId)).isEqualTo(before);
        assertThat(auditCount("admin.channel.models.updated")).isZero();
        assertThat(auditCount("admin.channel.models.removed")).isZero();
    }

    @Test
    void unknownModelIdReturns404ProblemDetailWithoutTouchingCatalog() throws Exception {
        addModels(channelId, entries("platform-a"));
        JsonNode before = storedCatalog(channelId);
        String path = modelsPath() + "?model_id=no-such-model";

        HttpResponse<String> patched = http("PATCH", path, "{\"capabilities\":[\"text\"]}");
        HttpResponse<String> deleted = http("DELETE", path, null);

        for (HttpResponse<String> response : List.of(patched, deleted)) {
            assertThat(response.statusCode()).isEqualTo(404);
            assertThat(JSON.readTree(response.body()).path("code").asText())
                    .isEqualTo("GATEWAY_MODEL_NOT_FOUND");
        }
        assertThat(storedCatalog(channelId)).isEqualTo(before);
        assertThat(auditCount("admin.channel.models.updated")).isZero();
        assertThat(auditCount("admin.channel.models.removed")).isZero();
    }

    @Test
    void retiredPathAddressingNoLongerSucceeds() throws Exception {
        addModels(channelId, entries("platform-a", "MiniMax/MiniMax-M4", "up-other-b"));
        JsonNode before = storedCatalog(channelId);
        String encodedSlash = URLEncoder.encode(PROVIDER + "/MiniMax/MiniMax-M4", StandardCharsets.UTF_8);

        // 旧路径形态只约束「不再生效」：拒绝层（容器、静态资源处理或路由）不在断言范围内，
        // 实际状态码与响应体类型写入测试输出，供复测记录。
        for (String retired : List.of("/platform-a", "/" + encodedSlash)) {
            for (String method : List.of("PATCH", "DELETE")) {
                HttpResponse<String> response = http(method, modelsPath() + retired,
                        "PATCH".equals(method) ? "{\"upstream_model_id\":\"x\"}" : null);
                String contentType = response.headers().firstValue("Content-Type").orElse("（无）");
                System.out.printf("旧路径形态 %s %s → HTTP %d，Content-Type=%s%n",
                        method, retired, response.statusCode(), contentType);
                assertThat(response.statusCode() / 100)
                        .as("%s %s 不得成功（实际 HTTP %d，%s）", method, retired, response.statusCode(), contentType)
                        .isNotEqualTo(2);
            }
        }

        assertThat(storedCatalog(channelId)).isEqualTo(before);
        assertThat(auditCount("admin.channel.models.updated")).isZero();
        assertThat(auditCount("admin.channel.models.removed")).isZero();
    }

    @Test
    void concurrentDuplicateAddsAreSerializedByRealMySqlRowLock() throws Exception {
        String body = batch(entries("model-a"));
        createChannelUpdateDelayTrigger();
        List<MvcResult> results;
        try {
            results = runConcurrently(() -> mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                    .header("Authorization", ItAccounts.bearer(operatorToken))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body))
                    .andReturn());
        } finally {
            jdbc.update("DROP TRIGGER IF EXISTS channel_model_update_delay");
        }

        assertThat(results).allSatisfy(result -> assertThat(result.getResponse().getStatus()).isEqualTo(200));
        List<Integer> added = results.stream()
                .map(result -> JSON.readTree(new String(
                        result.getResponse().getContentAsByteArray(), StandardCharsets.UTF_8))
                        .path("added").asInt())
                .toList();
        assertThat(added).containsExactlyInAnyOrder(1, 0);
        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree(
                "[" + stored(PROVIDER + "/model-a", "model-a", null) + "]"));
        assertThat(auditCount("admin.channel.models.added")).isEqualTo(1);
    }

    @Test
    void concurrentDuplicateRemovesAllowExactlyOneSuccess() throws Exception {
        addModels(channelId, entries("model-a"));
        jdbc.update("DELETE FROM system_audit_event");
        createChannelUpdateDelayTrigger();
        List<MvcResult> results;
        try {
            results = runConcurrently(() -> mvc.perform(
                    deleteModel(PROVIDER + "/model-a")
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andReturn());
        } finally {
            jdbc.update("DROP TRIGGER IF EXISTS channel_model_update_delay");
        }

        assertThat(results.stream().map(result -> result.getResponse().getStatus()).toList())
                .containsExactlyInAnyOrder(200, 404);
        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree("[]"));
        assertThat(auditCount("admin.channel.models.removed")).isEqualTo(1);
    }

    @Test
    void auditFailureRollsBackCatalogAddAndRemove() throws Exception {
        addModels(channelId, entries("model-seed"));
        jdbc.update("DELETE FROM system_audit_event");
        JsonNode before = storedCatalog(channelId);
        jdbc.execute("CREATE TRIGGER channel_model_audit_fail BEFORE INSERT ON system_audit_event"
                + " FOR EACH ROW BEGIN"
                + " IF NEW.action IN ('admin.channel.models.added', 'admin.channel.models.removed') THEN"
                + " SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'channel model audit failure fixture';"
                + " END IF; END");
        try {
            assertThatThrownBy(() -> mvc.perform(post("/api/v1/admin/channels/{id}/models", channelId)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(batch(entries("model-new")))))
                    .isInstanceOf(ServletException.class)
                    .hasRootCauseMessage("channel model audit failure fixture");
            assertThat(storedCatalog(channelId)).isEqualTo(before);

            assertThatThrownBy(() -> mvc.perform(
                    deleteModel(PROVIDER + "/model-seed")
                            .header("Authorization", ItAccounts.bearer(operatorToken))))
                    .isInstanceOf(ServletException.class)
                    .hasRootCauseMessage("channel model audit failure fixture");
            assertThat(storedCatalog(channelId)).isEqualTo(before);
            assertThat(auditCount("admin.channel.models.added")).isZero();
            assertThat(auditCount("admin.channel.models.removed")).isZero();
        } finally {
            jdbc.update("DROP TRIGGER IF EXISTS channel_model_audit_fail");
        }

        addModels(channelId, entries("model-after"));
        assertThat(storedCatalog(channelId)).isEqualTo(JSON.readTree("[" + stored(PROVIDER + "/model-seed", "model-seed", null)
                + "," + stored(PROVIDER + "/model-after", "model-after", null) + "]"));
    }

    private void createChannelUpdateDelayTrigger() {
        jdbc.update("DROP TRIGGER IF EXISTS channel_model_update_delay");
        jdbc.execute("CREATE TRIGGER channel_model_update_delay BEFORE UPDATE ON business_model_channel"
                + " FOR EACH ROW BEGIN DO SLEEP(0.25); END");
    }

    private Set<Thread> bodyDeadlineThreads() {
        return Thread.getAllStackTraces().keySet().stream()
                .filter(thread -> thread.getName().startsWith("channel-model-body-deadline"))
                .collect(Collectors.toSet());
    }

    private List<MvcResult> runConcurrently(Callable<MvcResult> action) throws Exception {
        ExecutorService executor = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Callable<MvcResult> synchronizedAction = () -> {
                ready.countDown();
                if (!start.await(5, TimeUnit.SECONDS)) {
                    throw new IllegalStateException("并发测试启动超时");
                }
                return action.call();
            };
            Future<MvcResult> first = executor.submit(synchronizedAction);
            Future<MvcResult> second = executor.submit(synchronizedAction);
            assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
            start.countDown();
            return List.of(first.get(15, TimeUnit.SECONDS), second.get(15, TimeUnit.SECONDS));
        } finally {
            start.countDown();
            executor.shutdownNow();
        }
    }

    private String modelsPath() {
        return "/api/v1/admin/channels/" + channelId + "/models";
    }

    private MockHttpServletRequestBuilder patchModel(String modelId) {
        return patch("/api/v1/admin/channels/{id}/models", channelId).queryParam("model_id", modelId);
    }

    private MockHttpServletRequestBuilder deleteModel(String modelId) {
        return delete("/api/v1/admin/channels/{id}/models", channelId).queryParam("model_id", modelId);
    }

    /** 经真实嵌入式容器收发，URI 解码由容器完成；operator 令牌与既有用例同走 Authorization 头。 */
    private HttpResponse<String> http(String method, String pathAndQuery, String jsonBody) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(
                        URI.create("http://127.0.0.1:" + port + pathAndQuery))
                .header("Authorization", ItAccounts.bearer(operatorToken));
        if (jsonBody == null) {
            request.method(method, HttpRequest.BodyPublishers.noBody());
        } else {
            request.header("Content-Type", "application/json")
                    .method(method, HttpRequest.BodyPublishers.ofString(jsonBody));
        }
        return CLIENT.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }

    /** 批量添加请求体（ModelBatchRequest）：条目只有上游模型 ID（可选能力标签），不带平台模型 ID。 */
    private static String batch(String entriesJson) {
        return "{\"models\":[" + entriesJson + "]}";
    }

    private static String entry(String upstream, String capabilitiesJson) {
        return "{\"upstream_model_id\":\"" + upstream + "\""
                + (capabilitiesJson == null ? "" : ",\"capabilities\":" + capabilitiesJson) + "}";
    }

    private static String entries(String... upstreams) {
        return String.join(",", java.util.Arrays.stream(upstreams)
                .map(upstream -> entry(upstream, null)).toList());
    }

    /** 已落库目录条目的期望形态：model_id 为「供应商标识/上游模型 ID」。 */
    private static String stored(String modelId, String upstream, String capabilitiesJson) {
        return "{\"model_id\":\"" + modelId + "\",\"upstream_model_id\":\"" + upstream + "\""
                + (capabilitiesJson == null ? "" : ",\"capabilities\":" + capabilitiesJson) + "}";
    }

    /** 经 MockMvc 批量添加并断言成功；入参是条目数组（不含外层 models 字段）。 */
    private void addModels(String id, String entriesJson) throws Exception {
        mvc.perform(post("/api/v1/admin/channels/{id}/models", id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(entriesJson)))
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

    private String createChannel(String provider, String protocol, String status, String catalogJson)
            throws Exception {
        String body = "{"
                + "\"name\":\"sync-channel\","
                + "\"provider\":\"" + provider + "\","
                + "\"custom_base_url\":\"http://127.0.0.1:" + upstream.port() + "/v1/\","
                + "\"custom_protocol\":\"" + protocol + "\","
                + "\"api_key\":\"" + TEST_KEY + "\"}";
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andReturn();
        String id = JSON.readTree(result.getResponse().getContentAsString()).path("id").asText();
        if (!"[]".equals(catalogJson)) {
            addModels(id, catalogJson);
        }
        if (!"active".equals(status)) {
            mvc.perform(patch("/api/v1/admin/channels/{id}", id)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"status\":\"" + status + "\"}"))
                    .andExpect(status().isOk());
        }
        return id;
    }

    /** 本地模型列表夹具：只监听回环地址，响应内容可由每个用例精确替换。 */
    private static final class ModelListServer {
        private final HttpServer server;
        private final AtomicInteger hits = new AtomicInteger();
        private final AtomicReference<String> method = new AtomicReference<>();
        private final AtomicReference<String> authorization = new AtomicReference<>();
        private final CountDownLatch bodyStarted = new CountDownLatch(1);
        private final CountDownLatch releaseBody = new CountDownLatch(1);
        private volatile int responseStatus = 200;
        private volatile String responseBody;
        private volatile boolean stallResponse;

        private ModelListServer(String responseBody) throws IOException {
            this.responseBody = responseBody;
            server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/v1/models", exchange -> {
                hits.incrementAndGet();
                method.set(exchange.getRequestMethod());
                authorization.set(exchange.getRequestHeaders().getFirst("Authorization"));
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                if (stallResponse) {
                    try {
                        exchange.sendResponseHeaders(responseStatus, 0);
                        try (var body = exchange.getResponseBody()) {
                            body.write("{\"data\":[".getBytes(StandardCharsets.UTF_8));
                            body.flush();
                            bodyStarted.countDown();
                            if (!releaseBody.await(30, TimeUnit.SECONDS)) {
                                throw new IOException("stalled body fixture was not released");
                            }
                            body.write("{\"id\":\"model-a\"}]}".getBytes(StandardCharsets.UTF_8));
                        }
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    } catch (IOException expected) {
                        // 客户端取消后写剩余正文会断开；释放闩锁后夹具必须自行收尾。
                    } finally {
                        bodyStarted.countDown();
                        exchange.close();
                    }
                    return;
                }
                byte[] body = this.responseBody.getBytes(StandardCharsets.UTF_8);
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

        private void stall() {
            stallResponse = true;
        }

        private void stop() {
            server.stop(0);
        }
    }
}
