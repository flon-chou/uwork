package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.api.ApiException;
import com.uwork.server.gateway.ChannelRouter;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.HashSet;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 等权候选快照、同渠道重试、故障转移与协议/成本过滤。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class FailoverIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String MARKER = "SECRET-PROMPT-MARKER-7f3a";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ChannelRouter router;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    private FakeUpstreamServer upstream;
    private HttpServer stopper;
    private String accessToken;
    private String gatewayToken;
    private String accountId;
    private String operatorToken;
    private String replyId = "reply-fo-1";

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        var provisioned = GatewayProvision.registerLoginDeviceToken(
                mvc, jdbc, mailBox, "failover-user@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        GatewayProvision.seedPrice(jdbc, 0.1);
        GatewayProvision.seedLot(jdbc, "lot00000000f", "account", accountId, "1000", false);
    }

    @AfterEach
    void teardown() {
        if (upstream != null) upstream.stop();
        if (stopper != null) stopper.stop(0);
    }

    @Test
    void 同渠道重试后按候选快照切换且失败尝试不计费() throws Exception {
        seedCustomChannel("first", "deepseek", upstream.baseUrl(), "openai");
        seedCustomChannel("second", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        upstream.failRequestsBeforeSuccess(2);

        String response = call(gatewayToken, replyId, "req-fo-1",
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}");
        assertThat(response).contains("\"content\":\"hi\"");
        assertThat(upstream.requestCount()).isEqualTo(3);

        List<Map<String, Object>> records = jdbc.queryForList(
                "SELECT retry_seq, channel_id, status, is_billable FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-fo-1' ORDER BY retry_seq");
        assertThat(records).hasSize(3);
        assertThat(records.get(0).get("channel_id")).isEqualTo(records.get(1).get("channel_id"));
        assertThat(records.get(2).get("channel_id")).isNotEqualTo(records.get(0).get("channel_id"));
        assertThat(String.valueOf(records.get(0).get("status"))).isEqualTo("failed");
        assertThat(String.valueOf(records.get(1).get("status"))).isEqualTo("failed");
        assertThat(String.valueOf(records.get(0).get("is_billable"))).isIn("false", "0");
        assertThat(String.valueOf(records.get(1).get("is_billable"))).isIn("false", "0");
        assertThat(String.valueOf(records.get(2).get("is_billable"))).isIn("true", "1");
    }

    @Test
    void 切换前守卫复检轮次已停止不继续发送() throws Exception {
        stopper = startStopperUpstream();
        String baseUrl = "http://127.0.0.1:" + stopper.getAddress().getPort() + "/v1";
        seedCustomChannel("first", "deepseek", baseUrl, "openai");
        seedCustomChannel("second", "deepseek", baseUrl, "openai");
        precheck(replyId);

        MvcResult result = callExpectStatus(gatewayToken, replyId, "req-fo-2",
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 409);
        assertThat(result.getResponse().getContentAsString()).contains("BILLING_ROUND_INVALID");
        Integer attempts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-fo-2'",
                Integer.class);
        assertThat(attempts).isEqualTo(2);
    }

    @Test
    void 候选穷尽显式CHANNEL_UNAVAILABLE() throws Exception {
        seedCustomChannel("first", "deepseek", upstream.baseUrl(), "openai");
        seedCustomChannel("second", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        upstream.setFailStatus(503);

        MvcResult result = callExpectStatus(gatewayToken, replyId, "req-fo-3",
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 503);
        assertThat(result.getResponse().getContentAsString()).contains("GATEWAY_CHANNEL_UNAVAILABLE");
        Integer failedAttempts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-fo-3'"
                        + " AND status = 'failed' AND is_billable = 0",
                Integer.class);
        assertThat(failedAttempts).isEqualTo(4);
    }

    @Test
    void 上游用户参数错误返回4xx不切换且透传脱敏摘要() throws Exception {
        seedCustomChannel("first", "deepseek", upstream.baseUrl(), "openai");
        seedCustomChannel("second", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        upstream.setFailResponse(400, "{\"error\":{\"message\":\"context length exceeded: 9000 > 8192\",\"type\":\"invalid_request_error\"}}", java.util.Map.of());

        MvcResult result = callExpectStatus(gatewayToken, replyId, "req-fo-4",
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 400);
        assertThat(result.getResponse().getContentAsString()).contains("GATEWAY_UPSTREAM_REJECTED").contains("context length exceeded");
        assertThat(upstream.requestCount()).isEqualTo(1);
        Integer attempts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-fo-4'", Integer.class);
        assertThat(attempts).isEqualTo(1);
    }

    @Test
    void 上游401切换候选并冷却渠道写审计() throws Exception {
        FakeUpstreamServer bad = FakeUpstreamServer.start();
        FakeUpstreamServer good = FakeUpstreamServer.start();
        try {
            bad.setFailResponse(401, "{\"error\":{\"message\":\"bad key\"}}", java.util.Map.of());
            // 候选序等权随机洗牌；先让 good 指 401 服务冷却之，再换址恢复——冷却候选排尾，
            // 使 bad 确定性排在首位，覆盖中继内 401→切换→成功全链
            String goodId = seedCustomChannel("good", "deepseek", bad.baseUrl(), "openai");
            precheck(replyId);
            callExpectStatus(gatewayToken, replyId, "req-fo-401-0",
                    "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 503);
            mvc.perform(patch("/api/v1/admin/channels/" + goodId)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"custom_base_url\":\"" + good.baseUrl() + "\",\"api_key\":\"sk-upstream-it\"}"))
                    .andExpect(status().isOk());
            String badId = seedCustomChannel("bad", "deepseek", bad.baseUrl(), "openai");
            String response = call(gatewayToken, replyId, "req-fo-401",
                    "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}");
            assertThat(response).contains("\"content\":\"hi\"");
            List<Map<String, Object>> records = jdbc.queryForList(
                    "SELECT retry_seq, status FROM business_gateway_call_record WHERE request_id = 'req-fo-401' ORDER BY retry_seq");
            assertThat(records).hasSize(2);
            assertThat(String.valueOf(records.get(0).get("status"))).isEqualTo("failed");
            Integer faults = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM system_audit_event WHERE action = 'gateway.channel_fault' AND subject_id = '"
                            + badId + "'", Integer.class);
            assertThat(faults).isEqualTo(1);
        } finally {
            bad.stop();
            good.stop();
        }
    }

    @Test
    void 上游429按RetryAfter退避后穷尽返回503() throws Exception {
        seedCustomChannel("only", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        upstream.setFailResponse(429, "{}", java.util.Map.of("retry-after", java.util.List.of("1")));
        long started = System.nanoTime();
        callExpectStatus(gatewayToken, replyId, "req-fo-429",
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 503);
        assertThat(java.time.Duration.ofNanos(System.nanoTime() - started)).isGreaterThanOrEqualTo(java.time.Duration.ofSeconds(1));
        assertThat(upstream.requestCount()).isEqualTo(2);
    }

    @Test
    void 路由过滤停用协议不一致与缺成本价渠道() throws Exception {
        String openaiId = seedCustomChannel("openai", "deepseek", upstream.baseUrl(), "openai");
        String anthropicId = seedCustomChannel(
                "anthropic", "deepseek", upstream.anthropicBaseUrl(), "anthropic");
        String disabledId = seedCustomChannel("disabled", "deepseek", upstream.baseUrl(), "openai");
        seedCustomChannel("no-cost", "company-private", upstream.baseUrl(), "openai");
        mvc.perform(patch("/api/v1/admin/channels/" + disabledId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"disabled\"}"))
                .andExpect(status().isOk());

        assertThat(router.route("deepseek-chat", "openai"))
                .extracting(candidate -> candidate.channel().id())
                .containsExactly(openaiId);
        assertThat(router.route("deepseek-chat", "anthropic"))
                .extracting(candidate -> candidate.channel().id())
                .containsExactly(anthropicId);
        assertThatThrownBy(() -> router.route("missing", "openai"))
                .isInstanceOfSatisfying(ApiException.class, failure ->
                        assertThat(failure.code()).isEqualTo("GATEWAY_CHANNEL_UNAVAILABLE"));
    }

    @Test
    void 同request_id重放返回409() throws Exception {
        seedCustomChannel("first", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        String body = "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}";
        call(gatewayToken, replyId, "req-fo-replay", body);
        MvcResult replayed = callExpectStatus(gatewayToken, replyId, "req-fo-replay", body, 409);
        assertThat(replayed.getResponse().getContentAsString()).contains("BILLING_CALL_REPLAYED");
        assertThat(upstream.requestCount()).isEqualTo(1);
    }

    @Test
    void 访问日志每次调用一行且零正文() throws Exception {
        seedCustomChannel("log", "deepseek", upstream.baseUrl(), "openai");
        upstream.setSseScript(java.util.List.of(
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"},\"finish_reason\":null}]}", "",
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":1}}", "",
                "data: [DONE]", ""));
        ch.qos.logback.classic.Logger accessLogger =
                (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(
                        com.uwork.server.gateway.GatewayAccessLogger.LOGGER_NAME);
        ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender =
                new ch.qos.logback.core.read.ListAppender<>();
        appender.start();
        accessLogger.addAppender(appender);
        try {
            precheck(replyId);
            String response = call(gatewayToken, replyId, "req-fo-log",
                    "{\"model\":\"deepseek-chat\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"" + MARKER + "\"}]}");
            assertThat(response).contains("[DONE]");
        } finally {
            accessLogger.detachAppender(appender);
        }
        assertThat(appender.list).hasSize(1);
        String line = appender.list.get(0).getFormattedMessage();
        assertThat(line).contains("\"request_id\":\"req-fo-log\"").contains("\"outcome\":\"ended\"").doesNotContain(MARKER);
    }

    @Test
    void 六供应商paramMapping种子数据结构合法() throws Exception {
        JsonNode seeds = JSON.readTree(
                new ClassPathResource("db/channel_param_mapping_seeds.json").getInputStream());
        JsonNode channels = seeds.path("channels");
        assertThat(channels.isArray()).isTrue();
        assertThat(channels.size()).isEqualTo(6);
        Set<String> providers = new HashSet<>();
        for (JsonNode channel : channels) {
            providers.add(channel.path("provider").asText());
            assertThat(channel.path("protocol").asText()).isEqualTo("openai");
            assertThat(channel.path("max_retries").asInt()).isPositive();
            assertThat(channel.path("timeout_ms").asInt()).isPositive();
            com.uwork.server.gateway.ChannelJson.validateParamMapping(
                    JSON.readTree(channel.path("param_mapping").toString()));
        }
        assertThat(providers)
                .containsExactlyInAnyOrder("dashscope", "deepseek", "zhipu", "moonshot", "minimax", "openai");
    }

    private String seedCustomChannel(String name, String provider, String baseUrl, String protocol)
            throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"provider\":\"" + provider
                                + "\",\"custom_base_url\":\"" + baseUrl + "\",\"custom_protocol\":\""
                                + protocol + "\",\"api_key\":\"sk-upstream-it\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String id = JSON.readTree(created.getResponse().getContentAsString()).path("id").asText();
        mvc.perform(post("/api/v1/admin/channels/" + id + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"model_id\":\"deepseek-chat\","
                                + "\"upstream_model_id\":\"deepseek-chat-upstream\"}]}"))
                .andExpect(status().isOk());
        return id;
    }

    private HttpServer startStopperUpstream() throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/models", exchange -> {
            byte[] body = "{\"data\":[]}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.createContext("/v1/chat/completions", exchange -> {
            jdbc.update("UPDATE business_settle_batch SET stop_reason = 'credit_exhausted' WHERE reply_id = ?",
                    replyId);
            byte[] body = "{\"error\":\"stopped\"}".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(500, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
        });
        server.start();
        return server;
    }

    private void precheck(String replyId) throws Exception {
        GatewayProvision.precheck(mvc, accessToken, replyId, "spc000000007");
    }

    private String call(String token, String replyId, String requestId, String body) throws Exception {
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + token)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        if (result.getResponse().getStatus() != 200) {
            throw new IllegalStateException("网关调用失败：" + result.getResponse().getContentAsString());
        }
        return result.getResponse().getContentAsString();
    }

    private MvcResult callExpectStatus(
            String token, String replyId, String requestId, String body, int expected) throws Exception {
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + token)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        assertThat(result.getResponse().getStatus()).isEqualTo(expected);
        return result;
    }
}
