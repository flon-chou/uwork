package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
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
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 渠道管理后端（US-PLT-05 后端半边）：密钥信封不回显、JSON 结构校验、探活、审计。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ChannelAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String INVALID_KEY_MARKER = "sk-invalid-header-secret";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.gateway.ChannelKeyCipher cipher;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_channel");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "channel-admin-op@example.com");
    }

    @Test
    void listsSixProductionPresetsWithoutCredentials() throws Exception {
        MvcResult result = mvc.perform(get("/api/v1/admin/channel-presets")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(6))
                .andExpect(jsonPath("$[0].provider").value("dashscope"))
                .andReturn();

        String response = result.getResponse().getContentAsString();
        assertThat(response).doesNotContain("api_key", "apiKey", "credential", "secret");
        Integer channels = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_channel", Integer.class);
        assertThat(channels).isZero();
    }

    @Test
    void createChannelEncryptsKeyAndNeverEchoesIt() throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk-live-SECRET-123", "[]")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").isString())
                .andExpect(jsonPath("$.api_key_configured").value(true))
                .andExpect(jsonPath("$.updated_at").isString())
                .andReturn();
        assertThat(result.getResponse().getContentAsString()).doesNotContain("sk-live-SECRET-123");

        byte[] stored =
                jdbc.queryForObject(
                        "SELECT api_key_cipher FROM business_model_channel", byte[].class);
        assertThat(stored).isNotNull();
        assertThat(new String(stored)).doesNotContain("sk-live-SECRET-123");
        assertThat(cipher.decrypt(stored)).isEqualTo("sk-live-SECRET-123");
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.channel.created'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
    }

    @Test
    void createRejectsMalformedApiKeysWithoutEchoingValues() throws Exception {
        for (String malformed : malformedKeys()) {
            String body = channelBody("sk", "[]").replace(
                    "\"api_key\":\"sk\"",
                    "\"api_key\":" + JSON.writeValueAsString(malformed));

            MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                    .andReturn();

            assertThat(result.getResponse().getContentAsString())
                    .doesNotContain(INVALID_KEY_MARKER, "X-Injected", "invalid header");
        }
        Integer channels = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_channel", Integer.class);
        assertThat(channels).isZero();
    }

    @Test
    void patchRejectsMalformedApiKeyWithoutEchoOrWrite() throws Exception {
        String id = createChannel("sk-original");
        byte[] before = jdbc.queryForObject(
                "SELECT api_key_cipher FROM business_model_channel WHERE id = ?", byte[].class, id);

        for (String malformed : malformedKeys()) {
            MvcResult result = mvc.perform(patch("/api/v1/admin/channels/" + id)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"api_key\":" + JSON.writeValueAsString(malformed) + "}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                    .andReturn();

            assertThat(result.getResponse().getContentAsString())
                    .doesNotContain(INVALID_KEY_MARKER, "X-Injected", "invalid header");
        }
        byte[] after = jdbc.queryForObject(
                "SELECT api_key_cipher FROM business_model_channel WHERE id = ?", byte[].class, id);
        assertThat(after).isEqualTo(before);
        assertThat(cipher.decrypt(after)).isEqualTo("sk-original");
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
        "http://upstream.invalid/a b"
    })
    void createRejectsInvalidBaseUrlsWithoutEcho(String baseUrl) throws Exception {
        String body = channelBody("sk", "[]").replace(
                "\"base_url\":\"http://upstream.invalid/v1\"",
                "\"base_url\":" + JSON.writeValueAsString(baseUrl));

        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                .andReturn();

        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("sk-url-secret", "user:password", baseUrl);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "ftp://upstream.invalid/v1",
        "https://user:password@upstream.invalid/v1",
        "https://upstream.invalid/v1?token=sk-url-secret",
        "https://upstream.invalid/v1#sk-url-secret",
        "http://upstream.invalid:99999/v1"
    })
    void patchRejectsInvalidBaseUrlWithoutWrite(String baseUrl) throws Exception {
        String id = createChannel("sk-original");
        MvcResult result = mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"base_url\":" + JSON.writeValueAsString(baseUrl)
                                + ",\"api_key\":\"sk-new\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                .andReturn();

        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("sk-url-secret", "user:password", baseUrl);
        assertThat(channelAdminBaseUrl(id)).isEqualTo("http://upstream.invalid/v1");
        assertThat(cipher.decrypt(jdbc.queryForObject(
                "SELECT api_key_cipher FROM business_model_channel WHERE id = ?", byte[].class, id)))
                .isEqualTo("sk-original");
    }

    @Test
    void baseUrlChangeRequiresNonblankNewApiKey() throws Exception {
        String id = createChannel("sk-original");
        for (String apiKey : new String[] {null, "", " ", "\t"}) {
            String apiKeyJson = apiKey == null ? "null" : JSON.writeValueAsString(apiKey);
            MvcResult result = mvc.perform(patch("/api/v1/admin/channels/" + id)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"base_url\":\"https://new-origin.invalid/v1\",\"api_key\":"
                                    + apiKeyJson + "}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                    .andReturn();

            assertThat(result.getResponse().getContentAsString()).doesNotContain("sk-original");
        }
        assertThat(channelAdminBaseUrl(id)).isEqualTo("http://upstream.invalid/v1");
        assertThat(cipher.decrypt(jdbc.queryForObject(
                "SELECT api_key_cipher FROM business_model_channel WHERE id = ?", byte[].class, id)))
                .isEqualTo("sk-original");
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "http://10.20.30.40:8080/v1",
        "http://model-gateway.internal/v1",
        "http://127.0.0.1:8080/v1",
        "http://[::1]:8080/v1"
    })
    void privateAndIntranetBaseUrlsRemainSupported(String baseUrl) throws Exception {
        String id = createChannel("sk-private", baseUrl);
        assertThat(channelAdminBaseUrl(id)).isEqualTo(baseUrl);
    }

    @Test
    void paramMappingWithoutWhitelistIsRejected() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk", "[{\"model_id\":\"m\",\"upstream_model_id\":\"m\"}]")
                                .replace("\"passthrough_fields\":[\"model\",\"messages\",\"stream\","
                                                + "\"enable_thinking\",\"thinking_budget\",\"reasoning_effort\"]",
                                        "\"x\"")
                                .replace("\"param_mapping\":{\"x\"}", "\"param_mapping\":{}")))
                .andExpect(status().isBadRequest());
    }

    @Test
    void modelCatalogStructureIsRejectedWhenMalformed() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk", "[{\"model_id\":\"m\"}]")))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk", "{\"not\":\"array\"}")))
                .andExpect(status().isBadRequest());
    }

    @Test
    void renameRejectsNonStringValues() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk", "[]")
                                .replace("\"param_mapping\":{",
                                        "\"param_mapping\":{\"rename\":{\"reasoning_effort\":123},")))
                .andExpect(status().isBadRequest());
    }

    @Test
    void retryPolicyRejectsUnconsumedFields() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk", "[]")
                                .replace("\"timeout_ms\":30000}",
                                        "\"timeout_ms\":30000,\"future_strategy\":1}")))
                .andExpect(status().isBadRequest());
    }

    @Test
    void modelCatalogRejectsNumericIdentifiers() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk", "[{\"model_id\":123,\"upstream_model_id\":\"m\"}]")))
                .andExpect(status().isBadRequest());
    }

    @Test
    void createAppliesNestedConfigurationDefaults() throws Exception {
        String body = channelBody("sk-defaults", "[]")
                .replace("\"retry_policy\":{\"max_retries\":2,\"timeout_ms\":30000}",
                        "\"retry_policy\":{}");
        MvcResult created = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.retry_policy.max_retries").value(1))
                .andExpect(jsonPath("$.retry_policy.timeout_ms").value(120000))
                .andExpect(jsonPath("$.param_mapping.protocol").value("openai"))
                .andReturn();
        String id = JSON.readTree(created.getResponse().getContentAsString()).path("id").asText();

        JsonNode storedRetry = JSON.readTree(jdbc.queryForObject(
                "SELECT retry_policy FROM business_model_channel WHERE id = ?", String.class, id));
        JsonNode storedMapping = JSON.readTree(jdbc.queryForObject(
                "SELECT param_mapping FROM business_model_channel WHERE id = ?", String.class, id));
        assertThat(storedRetry.path("max_retries").asInt()).isEqualTo(1);
        assertThat(storedRetry.path("timeout_ms").asInt()).isEqualTo(120000);
        assertThat(storedMapping.path("protocol").asText()).isEqualTo("openai");
    }

    @ParameterizedTest
    @ValueSource(strings = {"", " ", "unknown", "OPENAI", "OpenAI", "ANTHROPIC", "Anthropic"})
    void createRejectsInvalidProtocol(String protocol) throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk-invalid-protocol", "[]")
                                .replace("\"param_mapping\":{",
                                        "\"param_mapping\":{\"protocol\":\"" + protocol + "\",")))
                .andExpect(status().isBadRequest());
    }

    @ParameterizedTest
    @ValueSource(strings = {"", " ", "unknown", "OPENAI", "OpenAI", "ANTHROPIC", "Anthropic"})
    void patchRejectsInvalidProtocol(String protocol) throws Exception {
        String id = createAnthropicChannel();
        mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"param_mapping\":{\"passthrough_fields\":[\"model\"],"
                                + "\"protocol\":\"" + protocol + "\"}}"))
                .andExpect(status().isBadRequest());
        JsonNode storedMapping = JSON.readTree(jdbc.queryForObject(
                "SELECT param_mapping FROM business_model_channel WHERE id = ?", String.class, id));
        assertThat(storedMapping.path("protocol").asText()).isEqualTo("anthropic");
    }

    @Test
    void partialParamMappingPatchPreservesOmittedFields() throws Exception {
        String id = createAnthropicChannel();
        mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"param_mapping\":{\"rename\":{\"model\":\"upstream_model\"}}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.param_mapping.protocol").value("anthropic"))
                .andExpect(jsonPath("$.param_mapping.passthrough_fields[0]").value("model"))
                .andExpect(jsonPath("$.param_mapping.rename.model").value("upstream_model"))
                .andExpect(jsonPath("$.param_mapping.rename.reasoning_effort").doesNotExist())
                .andExpect(jsonPath("$.retry_policy.max_retries").value(4))
                .andExpect(jsonPath("$.retry_policy.timeout_ms").value(45000));

        mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"param_mapping\":{\"passthrough_fields\":[\"messages\"]}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.param_mapping.protocol").value("anthropic"))
                .andExpect(jsonPath("$.param_mapping.passthrough_fields.length()").value(1))
                .andExpect(jsonPath("$.param_mapping.passthrough_fields[0]").value("messages"))
                .andExpect(jsonPath("$.param_mapping.rename.model").value("upstream_model"));
    }

    @Test
    void partialRetryPolicyPatchPreservesOmittedFields() throws Exception {
        String id = createChannel("sk-partial-retry");
        mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"retry_policy\":{\"max_retries\":6}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.retry_policy.max_retries").value(6))
                .andExpect(jsonPath("$.retry_policy.timeout_ms").value(30000));

        mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"retry_policy\":{\"timeout_ms\":9000}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.retry_policy.max_retries").value(6))
                .andExpect(jsonPath("$.retry_policy.timeout_ms").value(9000));

        JsonNode storedRetry = JSON.readTree(jdbc.queryForObject(
                "SELECT retry_policy FROM business_model_channel WHERE id = ?", String.class, id));
        assertThat(storedRetry.path("max_retries").asInt()).isEqualTo(6);
        assertThat(storedRetry.path("timeout_ms").asInt()).isEqualTo(9000);
    }

    @Test
    void partialRetryPolicyPatchPreservesExplicitNullFields() throws Exception {
        String id = createAnthropicChannel();
        mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"retry_policy\":{\"max_retries\":6,\"timeout_ms\":null}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.retry_policy.max_retries").value(6))
                .andExpect(jsonPath("$.retry_policy.timeout_ms").value(45000));

        JsonNode storedRetry = JSON.readTree(jdbc.queryForObject(
                "SELECT retry_policy FROM business_model_channel WHERE id = ?", String.class, id));
        assertThat(storedRetry.path("max_retries").asInt()).isEqualTo(6);
        assertThat(storedRetry.path("timeout_ms").asInt()).isEqualTo(45000);
    }

    @Test
    void partialParamMappingPatchPreservesExplicitNullFields() throws Exception {
        String id = createAnthropicChannel();
        mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"param_mapping\":{\"passthrough_fields\":null,"
                                + "\"rename\":{\"model\":\"upstream_model\"},\"protocol\":null}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.param_mapping.passthrough_fields[0]").value("model"))
                .andExpect(jsonPath("$.param_mapping.rename.model").value("upstream_model"))
                .andExpect(jsonPath("$.param_mapping.rename.reasoning_effort").doesNotExist())
                .andExpect(jsonPath("$.param_mapping.protocol").value("anthropic"));

        mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"param_mapping\":{\"passthrough_fields\":[\"messages\"],"
                                + "\"rename\":null,\"protocol\":null}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.param_mapping.passthrough_fields.length()").value(1))
                .andExpect(jsonPath("$.param_mapping.passthrough_fields[0]").value("messages"))
                .andExpect(jsonPath("$.param_mapping.rename.model").value("upstream_model"))
                .andExpect(jsonPath("$.param_mapping.protocol").value("anthropic"));

        JsonNode storedMapping = JSON.readTree(jdbc.queryForObject(
                "SELECT param_mapping FROM business_model_channel WHERE id = ?", String.class, id));
        assertThat(storedMapping.path("passthrough_fields").path(0).asText()).isEqualTo("messages");
        assertThat(storedMapping.path("rename").path("model").asText()).isEqualTo("upstream_model");
        assertThat(storedMapping.path("protocol").asText()).isEqualTo("anthropic");
    }

    @Test
    void typedConfigurationRoundTripsAsSnakeCaseJson() throws Exception {
        String body = channelBody("sk-typed", "[{\"model_id\":\"m\",\"upstream_model_id\":\"upstream-m\"}]")
                .replace("\"param_mapping\":{",
                        "\"param_mapping\":{\"rename\":{\"reasoning_effort\":\"effort\"},"
                                + "\"protocol\":\"openai\",");
        MvcResult created = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.retry_policy.max_retries").value(2))
                .andExpect(jsonPath("$.retry_policy.timeout_ms").value(30000))
                .andExpect(jsonPath("$.param_mapping.protocol").value("openai"))
                .andExpect(jsonPath("$.param_mapping.rename.reasoning_effort").value("effort"))
                .andExpect(jsonPath("$.model_catalog[0].model_id").value("m"))
                .andReturn();
        String id = JSON.readTree(created.getResponse().getContentAsString()).path("id").asText();

        mvc.perform(patch("/api/v1/admin/channels/" + id)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"retry_policy\":{\"max_retries\":0,\"timeout_ms\":1000},"
                                + "\"param_mapping\":{\"passthrough_fields\":[\"model\"],"
                                + "\"rename\":{\"model\":\"upstream_model\"},\"protocol\":\"anthropic\"},"
                                + "\"model_catalog\":[{\"model_id\":\"m2\",\"upstream_model_id\":\"upstream-m2\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.retry_policy.max_retries").value(0))
                .andExpect(jsonPath("$.retry_policy.timeout_ms").value(1000))
                .andExpect(jsonPath("$.param_mapping.protocol").value("anthropic"))
                .andExpect(jsonPath("$.param_mapping.rename.model").value("upstream_model"))
                .andExpect(jsonPath("$.model_catalog[0].upstream_model_id").value("upstream-m2"));

        JsonNode storedRetry = JSON.readTree(jdbc.queryForObject(
                "SELECT retry_policy FROM business_model_channel WHERE id = ?", String.class, id));
        JsonNode storedMapping = JSON.readTree(jdbc.queryForObject(
                "SELECT param_mapping FROM business_model_channel WHERE id = ?", String.class, id));
        JsonNode storedCatalog = JSON.readTree(jdbc.queryForObject(
                "SELECT model_catalog FROM business_model_channel WHERE id = ?", String.class, id));
        assertThat(storedRetry.path("max_retries").asInt()).isZero();
        assertThat(storedRetry.path("timeout_ms").asInt()).isEqualTo(1000);
        assertThat(storedMapping.path("protocol").asText()).isEqualTo("anthropic");
        assertThat(storedMapping.path("rename").path("model").asText()).isEqualTo("upstream_model");
        assertThat(storedCatalog.path(0).path("upstream_model_id").asText()).isEqualTo("upstream-m2");
    }

    @Test
    void patchRotatesKeyWithoutEcho() throws Exception {
        String id = createChannel("sk-first");
        mvc.perform(patch("/api/v1/admin/channels/" + id)
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"api_key\":\"sk-second-KEY\",\"priority\":5}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.priority").value(5))
                .andExpect(jsonPath("$.api_key_configured").value(true))
                .andExpect(result -> assertThat(result.getResponse().getContentAsString())
                        .doesNotContain("sk-second-KEY"));
        byte[] stored = jdbc.queryForObject(
                "SELECT api_key_cipher FROM business_model_channel WHERE id = ?", byte[].class, id);
        assertThat(cipher.decrypt(stored)).isEqualTo("sk-second-KEY");
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.channel.updated'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
    }

    @Test
    void listChannelsShowsConfiguredButNotKey() throws Exception {
        createChannel("sk-listed");
        MvcResult result = mvc.perform(get("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode body = JSON.readTree(result.getResponse().getContentAsString());
        assertThat(body.isArray()).isTrue();
        assertThat(body.get(0).path("api_key_configured").asBoolean()).isTrue();
        assertThat(result.getResponse().getContentAsString()).doesNotContain("sk-listed");
    }

    @Test
    void probeHitsUpstreamWithoutUserTrafficAndRecordsAudit() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer server = startFakeUpstream(hits);
        try {
            String id = createChannel("sk-probe", "http://127.0.0.1:" + server.getAddress().getPort() + "/v1");
            mvc.perform(post("/api/v1/admin/channels/" + id + "/probe")
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(true))
                    .andExpect(jsonPath("$.http_status").value(200));
            assertThat(hits.get()).isEqualTo(1);
            Integer audit = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.channel.probed'",
                    Integer.class);
            assertThat(audit).isEqualTo(1);
        } finally {
            server.stop(0);
        }
    }

    @Test
    void probeMalformedStoredKeyReturnsGenericFailureWithoutLeak() throws Exception {
        String id = createChannel("sk-probe");
        String malformed = INVALID_KEY_MARKER + "\r\nX-Injected: yes";
        jdbc.update(
                "UPDATE business_model_channel SET api_key_cipher = ? WHERE id = ?",
                cipher.encrypt(malformed),
                id);

        MvcResult result = mvc.perform(post("/api/v1/admin/channels/" + id + "/probe")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(false))
                .andReturn();

        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(INVALID_KEY_MARKER, "X-Injected", "IllegalArgumentException", "invalid header");
        String metadata = jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event WHERE action = 'admin.channel.probed'",
                String.class);
        assertThat(metadata).doesNotContain(INVALID_KEY_MARKER, "X-Injected");
    }

    private HttpServer startFakeUpstream(AtomicInteger hits) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/models", exchange -> {
            hits.incrementAndGet();
            byte[] body = "{\"data\":[]}".getBytes();
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        return server;
    }

    private String createChannel(String apiKey) throws Exception {
        return createChannel(apiKey, "http://upstream.invalid/v1");
    }

    private String createChannel(String apiKey, String baseUrl) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody(apiKey, "[]").replace("http://upstream.invalid/v1", baseUrl)))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("id").asText();
    }

    private String channelAdminBaseUrl(String id) {
        return jdbc.queryForObject(
                "SELECT base_url FROM business_model_channel WHERE id = ?", String.class, id);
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

    private String createAnthropicChannel() throws Exception {
        String body = channelBody("sk-anthropic", "[]")
                .replace("\"param_mapping\":{",
                        "\"param_mapping\":{\"protocol\":\"anthropic\","
                                + "\"rename\":{\"reasoning_effort\":\"effort\"},")
                .replace("\"retry_policy\":{\"max_retries\":2,\"timeout_ms\":30000}",
                        "\"retry_policy\":{\"max_retries\":4,\"timeout_ms\":45000}");
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.param_mapping.protocol").value("anthropic"))
                .andExpect(jsonPath("$.retry_policy.max_retries").value(4))
                .andExpect(jsonPath("$.retry_policy.timeout_ms").value(45000))
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("id").asText();
    }

    private static String channelBody(String apiKey, String catalogJson) {
        return "{\"name\":\"primary\",\"provider\":\"deepseek\","
                + "\"base_url\":\"http://upstream.invalid/v1\","
                + "\"api_key\":\""
                + apiKey
                + "\",\"priority\":0,\"weight\":1,"
                + "\"retry_policy\":{\"max_retries\":2,\"timeout_ms\":30000},"
                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\",\"stream\","
                + "\"enable_thinking\",\"thinking_budget\",\"reasoning_effort\"]},"
                + "\"model_catalog\":"
                + catalogJson
                + "}";
    }
}
