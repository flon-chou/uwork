package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.util.Base64;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 网关路由/重试/故障转移（§6.7 PoC-5 语义；§9.9 六家种子数据结构）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class FailoverIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    String operatorToken;

    private FakeUpstreamServer primary;
    private FakeUpstreamServer backup;
    private HttpServer stopper;
    private String accessToken;
    private String accountId;
    private String gatewayToken;
    private String replyId = "reply-fo-1";

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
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
        primary = FakeUpstreamServer.start();
        backup = FakeUpstreamServer.start();
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "failover-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "failover-op@example.com");
        seedPrice();
        registerDeviceAndIssueToken();
        seedLot("1000");
    }

    @AfterEach
    void teardown() {
        if (primary != null) primary.stop();
        if (backup != null) backup.stop();
        if (stopper != null) stopper.stop(0);
    }

    @Test
    void 主渠道5xx按权重切换成功且失败尝试独立retrySeq不计费() throws Exception {
        seedChannel("primary", primary.baseUrl(), 10, 9);
        seedChannel("backup", backup.baseUrl(), 5, 1);
        precheck(replyId);
        primary.setFailStatus(500);

        String response = call(gatewayToken, replyId, "req-fo-1",
                "{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}");
        assertThat(response).contains("\"content\":\"hi\"");
        assertThat(primary.requestCount()).isEqualTo(1);
        assertThat(backup.requestCount()).isEqualTo(1);

        // 每次实际尝试独立 retry_seq；失败尝试 failed＋is_billable=0
        Integer failed = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-fo-1'"
                        + " AND retry_seq = 0 AND status = 'failed' AND is_billable = 0",
                Integer.class);
        assertThat(failed).isEqualTo(1);
        Integer succeeded = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-fo-1'"
                        + " AND retry_seq = 1 AND is_billable = 1",
                Integer.class);
        assertThat(succeeded).isEqualTo(1);
        String backupChannel = jdbc.queryForObject(
                "SELECT channel_id FROM business_gateway_call_record WHERE request_id = 'req-fo-1'"
                        + " AND retry_seq = 1",
                String.class);
        String backupId = jdbc.queryForObject(
                "SELECT id FROM business_model_channel WHERE base_url = ?", String.class, backup.baseUrl());
        assertThat(backupChannel).isEqualTo(backupId);
    }

    @Test
    void 切换前守卫复检轮次已停止不切换直接拒() throws Exception {
        // 主渠道收到请求时把轮标停（模拟流中观测触发停止后再切换）
        stopper = startStopperUpstream();
        seedChannel("stopper", "http://127.0.0.1:" + stopper.getAddress().getPort() + "/v1", 10, 9);
        seedChannel("backup", backup.baseUrl(), 5, 1);
        precheck(replyId);

        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", "req-fo-2")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        assertThat(result.getResponse().getStatus()).isEqualTo(409);
        assertThat(result.getResponse().getContentAsString()).contains("BILLING_ROUND_INVALID");
        // 未切换：备用上游零请求
        assertThat(backup.requestCount()).isZero();
    }

    @Test
    void 候选穷尽显式CHANNEL_UNAVAILABLE() throws Exception {
        seedChannel("primary", primary.baseUrl(), 10, 9);
        seedChannel("backup", backup.baseUrl(), 5, 1);
        precheck(replyId);
        primary.setFailStatus(500);
        backup.setFailStatus(503);

        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", "req-fo-3")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        assertThat(result.getResponse().getStatus()).isEqualTo(503);
        assertThat(result.getResponse().getContentAsString()).contains("GATEWAY_CHANNEL_UNAVAILABLE");
        Integer failedAttempts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-fo-3'"
                        + " AND status = 'failed' AND is_billable = 0",
                Integer.class);
        assertThat(failedAttempts).isEqualTo(2);
    }

    @Test
    void 上游直传类错误不切换() throws Exception {
        seedChannel("primary", primary.baseUrl(), 10, 9);
        seedChannel("backup", backup.baseUrl(), 5, 1);
        precheck(replyId);
        primary.setFailStatus(400);

        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", "req-fo-4")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        assertThat(result.getResponse().getStatus()).isEqualTo(502);
        assertThat(result.getResponse().getContentAsString()).contains("GATEWAY_UPSTREAM_ERROR");
        assertThat(backup.requestCount()).isZero();
    }

    @Test
    void 六供应商paramMapping种子数据结构合法() throws Exception {
        tools.jackson.databind.JsonNode seeds = new tools.jackson.databind.ObjectMapper().readTree(
                new ClassPathResource("db/channel_param_mapping_seeds.json").getInputStream());
        tools.jackson.databind.JsonNode channels = seeds.path("channels");
        assertThat(channels.isArray()).isTrue();
        assertThat(channels.size()).isEqualTo(6);
        java.util.Set<String> providers = new java.util.HashSet<>();
        for (tools.jackson.databind.JsonNode channel : channels) {
            providers.add(channel.path("provider").asText());
            String mapping = channel.path("param_mapping").toString();
            com.uwork.server.gateway.ChannelJson.validateParamMapping(
                    new tools.jackson.databind.ObjectMapper().readTree(mapping));
        }
        assertThat(providers)
                .containsExactlyInAnyOrder("dashscope", "deepseek", "zhipu", "moonshot", "minimax", "openai");
    }

    private HttpServer startStopperUpstream() throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/chat/completions", exchange -> {
            // 收到请求即停止轮次（模拟守卫耗尽语义触发），再注入 500
            jdbc.update(
                    "UPDATE business_settle_batch SET stop_reason = 'credit_exhausted' WHERE reply_id = ?",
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
            throw new IllegalStateException("网关调用失败："
                    + result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        }
        return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    private void registerDeviceAndIssueToken() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        MvcResult deviceResult = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"fo-dev\",\"platform\":\"darwin\",\"public_key\":\""
                                + Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String deviceId = com.jayway.jsonpath.JsonPath.read(
                deviceResult.getResponse().getContentAsString(), "$.device_id");
        MvcResult tokenResult = mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceId + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        gatewayToken = com.jayway.jsonpath.JsonPath.read(
                tokenResult.getResponse().getContentAsString(), "$.token");
    }

    private void precheck(String replyId) throws Exception {
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"space_id\":\"spc000000007\","
                                + "\"model_id\":\"model-a\"}"))
                .andExpect(status().isOk());
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000000f', 'model-a', 'deepseek', 0, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, 0.1, '2026-01-01 00:00:00')");
        // T05：供应商成本行种子（逐尝试冻结成本快照）
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr00000000f', 'deepseek', 'model-a', 'USD', 0.27,"
                        + " 1.1, 0.027, 0.27, '2026-01-01 00:00:00') ON DUPLICATE KEY UPDATE"
                        + " effective_from = VALUES(effective_from)");
    }

    private void seedChannel(String name, String baseUrl, int priority, int weight) throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"provider\":\"deepseek\",\"base_url\":\""
                                + baseUrl + "\",\"api_key\":\"sk-upstream-it\",\"priority\":" + priority
                                + ",\"weight\":" + weight + ",\"retry_policy\":{\"max_retries\":0},"
                                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\","
                                + "\"stream\",\"enable_thinking\",\"thinking_budget\",\"reasoning_effort\"]},"
                                + "\"model_catalog\":[{\"model_id\":\"model-a\","
                                + "\"upstream_model_id\":\"model-a-upstream\"}]}"))
                .andExpect(status().isOk());
    }

    private void seedLot(String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES ('lot00000000f', 'account', ?, 'purchase', ?, ?, '{}')",
                accountId,
                amount,
                amount);
    }
}
