package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
@TestPropertySource(properties = "uwork.byok.allow-private-network=true")
class ByokGatewayIT extends ItBase {

    private static final String OPENAI_URL = "/api/v1/model-gateway/byok/v1/chat/completions";
    private static final String ANTHROPIC_URL = "/api/v1/model-gateway/byok/anthropic/v1/messages";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String gatewayToken;
    private String accountId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_byok_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_model_channel");
        com.uwork.server.it.support.PriceSeed.clear(jdbc);
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        var provisioned = GatewayProvision.registerLoginDeviceToken(mvc, jdbc, mailBox, "byok-user@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    @Test
    void OpenAI调用落用量记录且不产生轮次与账务行() throws Exception {
        upstream.setSseScript(List.of(
                "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n",
                "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":4}}\n\n",
                "data: [DONE]\n\n"));
        int beforeBatches = count("business_settle_batch");
        int beforeUsage = count("business_usage_record");
        int beforeLedger = count("business_credit_ledger_entry");
        String body = "{\"model\":\"m-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"stream\":true}";

        MvcResult result = byokChat("reply-1", "req-1", upstream.baseUrl(), "sk-user", body);
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        assertThat(result.getResponse().getContentAsString(StandardCharsets.UTF_8)).contains("ok");

        Map<String, Object> row = jdbc.queryForMap(
                "SELECT status, usage_precision, input_tokens, output_tokens, upstream_host, account_id"
                        + " FROM business_byok_call_record WHERE request_id = 'req-1'");
        assertThat(row).containsEntry("status", "ended").containsEntry("usage_precision", "measured")
                .containsEntry("input_tokens", 3L).containsEntry("output_tokens", 4L)
                .containsEntry("upstream_host", "127.0.0.1").containsEntry("account_id", accountId);
        assertThat(count("business_settle_batch")).isEqualTo(beforeBatches);
        assertThat(count("business_usage_record")).isEqualTo(beforeUsage);
        assertThat(count("business_credit_ledger_entry")).isEqualTo(beforeLedger);
        assertThat(count("business_gateway_call_record")).isZero();

        FakeUpstreamServer.Captured sent = upstream.lastRequest();
        assertThat(sent.path()).isEqualTo("/v1/chat/completions");
        assertThat(headerValue(sent.headers(), "Authorization")).isEqualTo("Bearer sk-user");
        assertThat(headerValue(sent.headers(), "X-UWork-Byok-Key")).isNull();

        int hits = upstream.requestCount();
        MvcResult replay = byokChat("reply-1", "req-1", "http://127.0.0.1:9", "sk-user", body);
        if (replay.getRequest().isAsyncStarted()) {
            replay = mvc.perform(asyncDispatch(replay)).andReturn();
        }
        assertThat(replay.getResponse().getContentAsString(StandardCharsets.UTF_8)).contains("BILLING_CALL_REPLAYED");
        assertThat(upstream.requestCount()).isEqualTo(hits);

        MvcResult conflict = byokChat("reply-1", "req-1", upstream.baseUrl(), "sk-user",
                "{\"model\":\"m-b\",\"messages\":[]}");
        assertThat(conflict.getResponse().getStatus()).isEqualTo(409);
        assertThat(conflict.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("BILLING_CALL_CONFLICT");
        assertThat(upstream.requestCount()).isEqualTo(hits);
    }

    @Test
    void 临时上游失败后重试成功且每次尝试独立落记录() throws Exception {
        upstream.failRequestsBeforeSuccess(1);
        upstream.setJsonBody("{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"ok\"}}],"
                + "\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":8}}");

        MvcResult result = byokChat("reply-retry", "req-retry", upstream.baseUrl(), "sk-user",
                "{\"model\":\"m-a\",\"messages\":[]}");
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }

        assertThat(upstream.requestCount()).isEqualTo(2);
        List<String> statuses = jdbc.queryForList(
                "SELECT status FROM business_byok_call_record WHERE request_id = 'req-retry' ORDER BY retry_seq",
                String.class);
        assertThat(statuses).containsExactly("failed", "ended");
        assertThat(count("business_usage_record")).isZero();
        assertThat(count("business_settle_batch")).isZero();
    }

    @Test
    void Anthropic调用透传白名单并归并分帧用量() throws Exception {
        upstream.setSseScript(List.of(
                "event: message_start\n"
                        + "data: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"usage\":"
                        + "{\"input_tokens\":9,\"output_tokens\":1,\"cache_read_input_tokens\":2,"
                        + "\"cache_creation_input_tokens\":1}}}\n\n",
                "event: message_delta\n"
                        + "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},"
                        + "\"usage\":{\"output_tokens\":4}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"));
        int beforeBatches = count("business_settle_batch");
        int beforeUsage = count("business_usage_record");
        int beforeLedger = count("business_credit_ledger_entry");

        MvcResult result = mvc.perform(post(ANTHROPIC_URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant")
                        .header("X-UWork-Request-Id", "req-ant")
                        .header("X-UWork-Byok-Base-Url", upstream.anthropicBaseUrl())
                        .header("X-UWork-Byok-Key", "sk-user")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"claude-x\",\"max_tokens\":10,\"stream\":true,\"system\":\"s\","
                                + "\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],"
                                + "\"thinking\":{\"type\":\"enabled\",\"budget_tokens\":2048},"
                                + "\"output_config\":{\"effort\":\"high\"},\"tools\":[{\"name\":\"t\"}],"
                                + "\"tool_choice\":{\"type\":\"auto\"},\"stop_sequences\":[\"END\"],"
                                + "\"metadata\":{\"user_id\":\"u\"},\"temperature\":0.2,\"top_p\":0.8}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }

        FakeUpstreamServer.Captured sent = upstream.lastRequest();
        assertThat(sent.path()).isEqualTo("/v1/messages");
        assertThat(sent.body()).contains("\"model\":\"claude-x\"").contains("\"output_config\"")
                .contains("\"tools\"").contains("\"stop_sequences\"");
        assertThat(headerValue(sent.headers(), "x-api-key")).isEqualTo("sk-user");
        assertThat(headerValue(sent.headers(), "anthropic-version")).isEqualTo("2023-06-01");
        assertThat(headerValue(sent.headers(), "X-UWork-Byok-Key")).isNull();

        Map<String, Object> row = jdbc.queryForMap(
                "SELECT protocol, status, usage_precision, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens FROM business_byok_call_record"
                        + " WHERE request_id = 'req-ant'");
        assertThat(row).containsEntry("protocol", "anthropic").containsEntry("status", "ended")
                .containsEntry("usage_precision", "measured").containsEntry("input_tokens", 9L)
                .containsEntry("output_tokens", 4L).containsEntry("cache_read_tokens", 2L)
                .containsEntry("cache_write_tokens", 1L);
        assertThat(count("business_settle_batch")).isEqualTo(beforeBatches);
        assertThat(count("business_usage_record")).isEqualTo(beforeUsage);
        assertThat(count("business_credit_ledger_entry")).isEqualTo(beforeLedger);
    }

    @Test
    void Anthropic白名单外字段拒绝且不触达上游() throws Exception {
        MvcResult result = mvc.perform(post(ANTHROPIC_URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-reject")
                        .header("X-UWork-Request-Id", "req-reject")
                        .header("X-UWork-Byok-Base-Url", upstream.anthropicBaseUrl())
                        .header("X-UWork-Byok-Key", "sk-user")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"claude-x\",\"max_tokens\":10,\"messages\":[],\"top_k\":5}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(400);
        assertThat(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("GATEWAY_PARAM_REJECTED").contains("top_k");
        assertThat(upstream.requestCount()).isZero();
        assertThat(count("business_byok_call_record")).isZero();
    }

    @Test
    void 缺少BYOK密钥头返回四百且不落记录() throws Exception {
        MvcResult result = mvc.perform(post(OPENAI_URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-missing")
                        .header("X-UWork-Request-Id", "req-missing")
                        .header("X-UWork-Byok-Base-Url", upstream.baseUrl())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"m-a\",\"messages\":[]}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(400);
        assertThat(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("GATEWAY_PARAM_REJECTED");
        assertThat(upstream.requestCount()).isZero();
        assertThat(count("business_byok_call_record")).isZero();
    }

    @Test
    void 无效网关令牌返回四零一且不触达上游() throws Exception {
        MvcResult result = mvc.perform(post(OPENAI_URL)
                        .header("Authorization", "Bearer invalid")
                        .header("X-UWork-Reply-Id", "reply-auth")
                        .header("X-UWork-Request-Id", "req-auth")
                        .header("X-UWork-Byok-Base-Url", upstream.baseUrl())
                        .header("X-UWork-Byok-Key", "sk-user")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"m-a\",\"messages\":[]}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(401);
        assertThat(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("GATEWAY_TOKEN_INVALID");
        assertThat(upstream.requestCount()).isZero();
        assertThat(count("business_byok_call_record")).isZero();
    }

    @Test
    void 登录态模型探测成功并返回供应商预设() throws Exception {
        MvcResult probe = mvc.perform(post("/api/v1/me/byok/models")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"base_url\":\"" + upstream.baseUrl()
                                + "\",\"protocol\":\"openai\",\"api_key\":\"sk-user\"}"))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(com.jayway.jsonpath.JsonPath.<List<Map<String, String>>>read(
                probe.getResponse().getContentAsString(), "$.models")).isEmpty();

        MvcResult providers = mvc.perform(get("/api/v1/me/byok/providers")
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andReturn();
        Integer providerCount = com.jayway.jsonpath.JsonPath.read(
                providers.getResponse().getContentAsString(), "$.providers.length()");
        assertThat(providerCount).isEqualTo(9);
    }

    @Test
    void 模型探测上游不可达返回网关上游错误() throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/me/byok/models")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"base_url\":\"http://127.0.0.1:9\","
                                + "\"protocol\":\"openai\",\"api_key\":\"sk-user\"}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(503);
        assertThat(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("GATEWAY_CHANNEL_UNAVAILABLE").contains("\"http_status\":-1");
    }

    private MvcResult byokChat(
            String replyId, String requestId, String baseUrl, String key, String body) throws Exception {
        return mvc.perform(post(OPENAI_URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", requestId)
                        .header("X-UWork-Byok-Base-Url", baseUrl)
                        .header("X-UWork-Byok-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andReturn();
    }

    private int count(String table) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM " + table, Integer.class);
    }

    private static String headerValue(Map<String, List<String>> headers, String name) {
        for (var entry : headers.entrySet()) {
            if (entry.getKey().equalsIgnoreCase(name) && !entry.getValue().isEmpty()) {
                return entry.getValue().get(0);
            }
        }
        return null;
    }
}
