package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.it.support.GatewayProvision;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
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

/** 简化渠道管理契约：代码适配器、一次性预检、密钥保护与探活持久化。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ChannelAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String INVALID_KEY_MARKER = "sk-invalid-header-secret";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ChannelKeyCipher cipher;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_channel");
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
    }

    @Test
    void listsSixAdapterSummariesWithoutConnectionFieldsOrCredentials() throws Exception {
        MvcResult result = mvc.perform(get("/api/v1/admin/channel-presets")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(6))
                .andExpect(jsonPath("$[0].provider").value("dashscope"))
                .andReturn();

        JsonNode presets = JSON.readTree(result.getResponse().getContentAsString());
        assertThat(presets).allSatisfy(preset -> assertThat(preset.propertyNames())
                .containsExactlyInAnyOrder("provider", "label", "icon_url"));
        assertThat(presets).allSatisfy(preset -> assertThat(preset.path("icon_url").asText())
                .startsWith("http://localhost/model-icons/"));
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("api_key", "apiKey", "credential", "secret", "base_url", "param_mapping");
        assertThat(channelCount()).isZero();
    }

    @Test
    void presetCreateAcceptsOnlyNameProviderAndKeyBeforePreflight() throws Exception {
        String malformed = INVALID_KEY_MARKER + "\r\nX-Injected: yes";
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"preset\",\"provider\":\"deepseek\",\"api_key\":"
                                + JSON.writeValueAsString(malformed) + "}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(INVALID_KEY_MARKER, "X-Injected", "base_url", "param_mapping");
        assertThat(channelCount()).isZero();
    }

    @Test
    void customCreatePreflightsEncryptsKeyAndReturnsOnlyBusinessFields() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer upstream = startModelsServer(hits, 200);
        try {
            String key = "sk-live-SECRET-123";
            MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(customBody(key, upstreamUrl(upstream), "openai")))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.provider_label").value("company-private"))
                    .andExpect(jsonPath("$.api_key_configured").value(true))
                    .andExpect(jsonPath("$.model_count").value(0))
                    .andExpect(jsonPath("$.custom_base_url").value(upstreamUrl(upstream)))
                    .andExpect(jsonPath("$.custom_protocol").value("openai"))
                    .andExpect(jsonPath("$.base_url").value(upstreamUrl(upstream)))
                    .andExpect(jsonPath("$.model_catalog").isArray())
                    .andExpect(jsonPath("$.updated_at").isString())
                    .andReturn();

            String response = result.getResponse().getContentAsString();
            assertThat(response).doesNotContain(key, "priority", "weight", "retry_policy", "param_mapping");
            JsonNode created = JSON.readTree(response);
            assertThat(created.propertyNames()).containsExactlyInAnyOrder(
                    "id", "name", "provider", "provider_label", "icon_url", "base_url", "status",
                    "api_key_configured", "model_count", "custom_base_url", "custom_protocol", "model_catalog",
                    "last_probe_at", "last_probe_ok", "last_probe_http_status",
                    "last_probe_latency_ms", "updated_at");
            assertThat(hits.get()).isEqualTo(1);
            byte[] stored = jdbc.queryForObject(
                    "SELECT api_key_cipher FROM business_model_channel WHERE id = ?",
                    byte[].class, created.path("id").asText());
            assertThat(cipher.decrypt(stored)).isEqualTo(key);
            assertThat(new String(stored)).doesNotContain(key);
            assertThat(auditCount("admin.channel.created")).isEqualTo(1);
            assertThat(auditMetadata("admin.channel.created"))
                    .doesNotContain(key, "api_key", "cipher");
        } finally {
            upstream.stop(0);
        }
    }

    @Test
    void preflightIsOneShotAndDoesNotPersistChannelKeyOrAudit() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer upstream = startModelsServer(hits, 200);
        try {
            String key = "sk-preflight-secret";
            MvcResult result = mvc.perform(post("/api/v1/admin/channels/preflight")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"provider\":\"company-private\",\"api_key\":\"" + key
                                    + "\",\"custom_base_url\":\"" + upstreamUrl(upstream)
                                    + "\",\"custom_protocol\":\"openai\"}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(true))
                    .andExpect(jsonPath("$.http_status").value(200))
                    .andReturn();

            assertThat(hits.get()).isEqualTo(1);
            assertThat(channelCount()).isZero();
            assertThat(auditCount("admin.channel.created")).isZero();
            assertThat(result.getResponse().getContentAsString())
                    .doesNotContain(key, "api_key", "credential", "secret");
        } finally {
            upstream.stop(0);
        }
    }

    @Test
    void createRechecksConnectionAndDoesNotInsertWhenPreflightFails() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer upstream = startModelsServer(hits, 503);
        try {
            String key = "sk-failed-preflight";
            MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(customBody(key, upstreamUrl(upstream), "openai")))
                    .andExpect(status().isServiceUnavailable())
                    .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"))
                    .andExpect(jsonPath("$.http_status").value(503))
                    .andReturn();

            assertThat(hits.get()).isEqualTo(1);
            assertThat(channelCount()).isZero();
            assertThat(auditCount("admin.channel.created")).isZero();
            assertThat(result.getResponse().getContentAsString()).doesNotContain(key);
        } finally {
            upstream.stop(0);
        }
    }

    @Test
    void malformedApiKeysAreRejectedWithoutEchoWriteOrUpstreamCall() throws Exception {
        for (String malformed : malformedKeys()) {
            MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(customBody(malformed, "http://127.0.0.1:9/v1", "openai")))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                    .andReturn();
            assertThat(result.getResponse().getContentAsString())
                    .doesNotContain(INVALID_KEY_MARKER, "X-Injected", "invalid header");
        }
        assertThat(channelCount()).isZero();
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "ftp://upstream.invalid/v1",
        "https://user:password@upstream.invalid/v1",
        "https://upstream.invalid/v1?token=sk-url-secret",
        "https://upstream.invalid/v1#sk-url-secret",
        "http:///v1",
        "http://upstream.invalid:99999/v1",
        "http://upstream.invalid:/v1",
        "http://upstream.invalid:0/v1",
        "http://upstream.invalid:abc/v1",
        "http://upstream.invalid/%zz",
        "/relative/v1",
        "http://upstream.invalid/a b",
        "http://169.254.169.254/latest/meta-data",
        "http://100.100.100.200/v1",
        "http://[fe80::1]/v1",
        "http://[::ffff:169.254.169.254]/v1",
        "http://[fd00:ec2::254]/v1"
    })
    void invalidCustomBaseUrlsAreRejectedWithoutEcho(String baseUrl) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(customBody("sk", baseUrl, "openai")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("sk-url-secret", "user:password", baseUrl);
        assertThat(channelCount()).isZero();
    }

    @ParameterizedTest
    @ValueSource(strings = {"", " ", "unknown", "OPENAI", "OpenAI", "ANTHROPIC", "Anthropic"})
    void invalidCustomProtocolsAreRejected(String protocol) throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(customBody("sk", "http://127.0.0.1:9/v1", protocol)))
                .andExpect(status().isBadRequest());
        assertThat(channelCount()).isZero();
    }

    @Test
    void removedTechnicalFieldsAreRejectedInsteadOfSilentlyIgnored() throws Exception {
        String body = customBody("sk", "http://127.0.0.1:9/v1", "openai")
                .replace("\"name\"", "\"base_url\":\"http://127.0.0.1:9/v1\",\"name\"");
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest());

        AtomicInteger hits = new AtomicInteger();
        HttpServer upstream = startModelsServer(hits, 200);
        try {
            String id = createChannel("sk-original", upstreamUrl(upstream), "openai");
            mvc.perform(patch("/api/v1/admin/channels/" + id)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"priority\":5}"))
                    .andExpect(status().isBadRequest());
        } finally {
            upstream.stop(0);
        }
    }

    @Test
    void customAddressChangeRequiresNewKeyAndProtocolChangeDoesNotForwardOldKey() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer upstream = startModelsServer(hits, 200);
        try {
            String id = createChannel("sk-original", upstreamUrl(upstream), "openai");
            for (String apiKey : new String[] {null, "", " ", "\t"}) {
                String apiKeyJson = apiKey == null ? "null" : JSON.writeValueAsString(apiKey);
                mvc.perform(patch("/api/v1/admin/channels/" + id)
                                .header("Authorization", ItAccounts.bearer(operatorToken))
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"custom_base_url\":\"https://new-origin.invalid/v1\","
                                        + "\"api_key\":" + apiKeyJson + "}"))
                        .andExpect(status().isBadRequest())
                        .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
            }
            assertThat(storedCustomBaseUrl(id)).isEqualTo(upstreamUrl(upstream));
            assertThat(cipher.decrypt(jdbc.queryForObject(
                    "SELECT api_key_cipher FROM business_model_channel WHERE id = ?",
                    byte[].class, id))).isEqualTo("sk-original");

            mvc.perform(patch("/api/v1/admin/channels/" + id)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"custom_protocol\":\"anthropic\"}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.custom_protocol").value("anthropic"));
        } finally {
            upstream.stop(0);
        }
    }

    @Test
    void patchRotatesKeyRenamesAndDisablesWithoutEchoOrTechnicalAuditFields() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer upstream = startModelsServer(hits, 200);
        try {
            String id = createChannel("sk-first", upstreamUrl(upstream), "openai");
            MvcResult result = mvc.perform(patch("/api/v1/admin/channels/" + id)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"name\":\"renamed\",\"api_key\":\"sk-second-KEY\","
                                    + "\"status\":\"disabled\"}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.name").value("renamed"))
                    .andExpect(jsonPath("$.status").value("disabled"))
                    .andExpect(jsonPath("$.api_key_configured").value(true))
                    .andReturn();
            assertThat(result.getResponse().getContentAsString()).doesNotContain("sk-second-KEY");
            assertThat(cipher.decrypt(jdbc.queryForObject(
                    "SELECT api_key_cipher FROM business_model_channel WHERE id = ?",
                    byte[].class, id))).isEqualTo("sk-second-KEY");
            JsonNode metadata = JSON.readTree(auditMetadata("admin.channel.updated"));
            assertThat(metadata.path("after").path("api_key_rotated").asBoolean()).isTrue();
            assertThat(metadata.toString()).doesNotContain("sk-second-KEY", "priority", "weight",
                    "retry_policy", "param_mapping");
        } finally {
            upstream.stop(0);
        }
    }

    @Test
    void probePersistsResultAndMalformedStoredKeyReturnsGenericFailure() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer upstream = startModelsServer(hits, 200);
        try {
            String id = createChannel("sk-probe", upstreamUrl(upstream), "openai");
            hits.set(0);
            mvc.perform(post("/api/v1/admin/channels/" + id + "/probe")
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(true))
                    .andExpect(jsonPath("$.http_status").value(200));
            assertThat(hits.get()).isEqualTo(1);
            var row = jdbc.queryForMap("SELECT last_probe_ok, last_probe_http_status,"
                    + " last_probe_latency_ms, last_probe_at FROM business_model_channel WHERE id = ?", id);
            assertThat(row.get("last_probe_ok")).isEqualTo(true);
            assertThat(((Number) row.get("last_probe_http_status")).intValue()).isEqualTo(200);
            assertThat(row.get("last_probe_at")).isNotNull();

            String malformed = INVALID_KEY_MARKER + "\r\nX-Injected: yes";
            jdbc.update("UPDATE business_model_channel SET api_key_cipher = ? WHERE id = ?",
                    cipher.encrypt(malformed), id);
            MvcResult result = mvc.perform(post("/api/v1/admin/channels/" + id + "/probe")
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(false))
                    .andReturn();
            assertThat(result.getResponse().getContentAsString())
                    .doesNotContain(INVALID_KEY_MARKER, "X-Injected", "IllegalArgumentException");
            assertThat(jdbc.queryForObject(
                    "SELECT last_probe_ok FROM business_model_channel WHERE id = ?",
                    Boolean.class, id)).isFalse();
            assertThat(auditMetadata("admin.channel.probed"))
                    .doesNotContain(INVALID_KEY_MARKER, "X-Injected", "api_key", "cipher");
        } finally {
            upstream.stop(0);
        }
    }

    @Test
    void listIncludesCatalogAndProbeSummaryWithoutKey() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer upstream = startModelsServer(hits, 200);
        try {
            String id = createChannel("sk-listed", upstreamUrl(upstream), "openai");
            mvc.perform(post("/api/v1/admin/channels/" + id + "/models")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"models\":[{\"model_id\":\"platform-a\","
                                    + "\"upstream_model_id\":\"upstream-a\"}]}"))
                    .andExpect(status().isOk());
            mvc.perform(post("/api/v1/admin/channels/" + id + "/probe")
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andExpect(status().isOk());
            MvcResult result = mvc.perform(get("/api/v1/admin/channels")
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$[0].model_count").value(1))
                    .andExpect(jsonPath("$[0].model_catalog[0].model_id").value("platform-a"))
                    .andExpect(jsonPath("$[0].last_probe_ok").value(true))
                    .andReturn();
            assertThat(result.getResponse().getContentAsString()).doesNotContain("sk-listed");
        } finally {
            upstream.stop(0);
        }
    }

    private String createChannel(String apiKey, String baseUrl, String protocol) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(customBody(apiKey, baseUrl, protocol)))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("id").asText();
    }

    private static String customBody(String apiKey, String baseUrl, String protocol) {
        return "{\"name\":\"private-channel\",\"provider\":\"company-private\",\"api_key\":"
                + JSON.writeValueAsString(apiKey) + ",\"custom_base_url\":"
                + JSON.writeValueAsString(baseUrl) + ",\"custom_protocol\":"
                + JSON.writeValueAsString(protocol) + "}";
    }

    private static HttpServer startModelsServer(AtomicInteger hits, int status) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/models", exchange -> {
            hits.incrementAndGet();
            byte[] body = "{\"data\":[]}".getBytes();
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(status, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        return server;
    }

    private static String upstreamUrl(HttpServer server) {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/v1";
    }

    private String storedCustomBaseUrl(String id) {
        return jdbc.queryForObject(
                "SELECT custom_base_url FROM business_model_channel WHERE id = ?", String.class, id);
    }

    private Integer channelCount() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM business_model_channel", Integer.class);
    }

    private Integer auditCount(String action) {
        return jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = ?", Integer.class, action);
    }

    private String auditMetadata(String action) {
        return jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event WHERE action = ?"
                        + " ORDER BY occurred_at DESC LIMIT 1",
                String.class, action);
    }

    private static List<String> malformedKeys() {
        String marker = INVALID_KEY_MARKER;
        return List.of(
                marker + "\r\nX-Injected: yes",
                marker + "\nX-Injected: yes",
                marker + "\tsegment",
                marker + (char) 0,
                marker + (char) 127,
                marker + "é");
    }
}
