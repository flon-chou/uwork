package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.it.support.FakeUpstreamServer;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.util.Base64;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 网关出口 I（§6.5/§5.5.2-2；REQ-BILLING-03、HAZARD-03）：四关联准入、参数保真、SSE 中继、幂等。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class GatewayProxyIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    String operatorToken;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String accountId;
    private String gatewayToken;
    private String replyId = "reply-gw-1";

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
        upstream = FakeUpstreamServer.start();
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "gateway-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "gateway-op@example.com");
        seedPrice();
        registerDeviceAndIssueToken();
        seedChannel(upstream.baseUrl());
        seedLot("1000");
        precheck(replyId, "spc000000005");
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    @Test
    void 无令牌与吊销令牌401且上游零请求() throws Exception {
        mvc.perform(post(URL)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", "req-noauth")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(chatBody(null)))
                .andExpect(status().isUnauthorized())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.code")
                        .value("GATEWAY_TOKEN_INVALID"));
        assertThat(upstream.requestCount()).isZero();

        // 吊销即时生效（Task 5 行级断言的网关面复验）
        String tokenId = jdbc.queryForObject(
                "SELECT id FROM business_gateway_token", String.class);
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete(
                                "/api/v1/gateway-tokens/" + tokenId)
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk());
        callExpectStatus(gatewayToken, replyId, "req-revoked", chatBody(null), 401);
        assertThat(upstream.requestCount()).isZero();
    }

    @Test
    void 无预检轮伪造归属closed重放各拒绝且上游零请求() throws Exception {
        callExpectStatus(gatewayToken, "reply-missing", "req-noround", chatBody(null), 409);
        assertThat(upstream.requestCount()).isZero();

        // 伪造归属：他人令牌打本账号轮
        String otherAccess = ItAccounts.registerAndLogin(mvc, mailBox, "gateway-other@example.com");
        String otherToken = registerDeviceAndIssueTokenWith(otherAccess);
        callExpectStatus(otherToken, replyId, "req-forged", chatBody(null), 409);
        assertThat(upstream.requestCount()).isZero();

        // closed 轮重放
        mvc.perform(post("/api/v1/billing/rounds/" + replyId + "/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\"}"))
                .andExpect(status().isOk());
        callExpectStatus(gatewayToken, replyId, "req-closed", chatBody(null), 409);
        assertThat(upstream.requestCount()).isZero();
        Integer records = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record", Integer.class);
        assertThat(records).isZero();
    }

    @Test
    void 思考参数五态经网关到上游逐字段保真() throws Exception {
        // ① 开＋预算型
        JsonNode body1 = upstreamBodyOf("req-think-1",
                "{\"enable_thinking\":true,\"thinking_budget\":16384}");
        assertThat(body1.path("enable_thinking").asBoolean()).isTrue();
        assertThat(body1.path("thinking_budget").asInt()).isEqualTo(16384);
        // ② 关
        JsonNode body2 = upstreamBodyOf("req-think-2", "{\"enable_thinking\":false}");
        assertThat(body2.path("enable_thinking").asBoolean()).isFalse();
        assertThat(body2.has("thinking_budget")).isFalse();
        // ③ 三档强度
        JsonNode body3 = upstreamBodyOf("req-think-3", "{\"reasoning_effort\":\"high\"}");
        assertThat(body3.path("reasoning_effort").asText()).isEqualTo("high");
        // ④ 未配置：请求体不含该字段（§9.10-①）
        JsonNode body4 = upstreamBodyOf("req-think-4", null);
        assertThat(body4.has("enable_thinking")).isFalse();
        assertThat(body4.has("reasoning_effort")).isFalse();
        assertThat(body4.has("thinking_budget")).isFalse();
        // ⑤ 模型名替换为渠道上游模型（严格身份 P-3 的目录映射）
        assertThat(body1.path("model").asText()).isEqualTo("model-a-upstream");
        assertThat(body1.path("messages").isArray()).isTrue();
    }

    // T05 价格-1（F13）：预检 A 后请求获准集内的 B——按 B 冻结价结算（record 快照=B 子集），
    // 渠道供应商成本行逐尝试冻结（价格-4 落库半边）
    @Test
    void precheckAThenCallBSettlesAtBFrozenPrice() throws Exception {
        // 种子 B：用户价＋供应商成本行（都在有生效价模型集→进冻结价格集）
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc0000000b2', 'model-b', 'deepseek', 0, 1,"
                        + " 0.21, 0.84, 0, 0, 0, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE input_credits_per_ktok = VALUES(input_credits_per_ktok)");
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr0000000b2', 'deepseek', 'model-b', 'USD',"
                        + " 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)");
        // 渠道目录登记 model-b 映射（严格身份 P-3）
        String channelId = jdbc.queryForObject(
                "SELECT id FROM business_model_channel LIMIT 1", String.class);
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .patch("/api/v1/admin/channels/" + channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"model_catalog\":[{\"model_id\":\"model-a\","
                                + "\"upstream_model_id\":\"model-a-upstream\"},{\"model_id\":\"model-b\","
                                + "\"upstream_model_id\":\"model-b-upstream\"}]}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .status().isOk());
        String replyB = replyId + "-pb";
        precheck(replyB, "spc000000005");
        String body = "{\"model\":\"model-b\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}";
        call(gatewayToken, replyB, "req-bprice", body);

        // record 快照=B 模型不可变子集＋供应商成本（price_id 可追溯）
        String recordSnapshot = jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-bprice' AND retry_seq = 0",
                String.class);
        assertThat(recordSnapshot).contains("\"model-b\"").doesNotContain("\"model-a\"");
        assertThat(recordSnapshot).contains("0.21").contains("ppr0000000b2");
        // 结算按 B 冻结价（仿真上游 usage=10/5：raw=10/1000×0.21+5/1000×0.84=0.0063；
        // 若错用 A 价 1.7/5.1 则得 0.0255——两价数值可区分）
        var usage = jdbc.queryForMap(
                "SELECT raw_credits, `precision` FROM business_usage_record"
                        + " WHERE request_id = 'req-bprice'");
        assertThat(String.valueOf(usage.get("precision"))).isEqualTo("measured");
        assertThat(new java.math.BigDecimal(String.valueOf(usage.get("raw_credits"))))
                .isEqualByComparingTo(new java.math.BigDecimal("0.0063"));
    }

    @Test
    void 白名单外顶层字段显式400() throws Exception {
        String body = "{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],"
                + "\"future_vendor_param\":true}";
        callExpectStatus(gatewayToken, replyId, "req-reject-1", body, 400);
        // 渠道级：DTO 已声明但渠道未登记（seed 未含 seed 字段）
        String withSeed = "{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],"
                + "\"seed\":42}";
        callExpectStatus(gatewayToken, replyId, "req-reject-2", withSeed, 400);
        assertThat(upstream.requestCount()).isZero();
    }

    @Test
    void 流式分块顺序与思考正文块保真中继() throws Exception {
        List<String> frames = List.of(
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"思考第一段\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"思考第二段\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"正文A\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"正文B\"}}]}\n\n",
                "data: [DONE]\n\n");
        upstream.setSseScript(frames);
        String response = call(gatewayToken, replyId, "req-sse",
                "{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"stream\":true}");
        int thinking1 = response.indexOf("思考第一段");
        int thinking2 = response.indexOf("思考第二段");
        int contentA = response.indexOf("正文A");
        int contentB = response.indexOf("正文B");
        int done = response.indexOf("[DONE]");
        assertThat(thinking1).isGreaterThanOrEqualTo(0);
        assertThat(thinking2).isGreaterThan(thinking1);
        assertThat(contentA).isGreaterThan(thinking2);
        assertThat(contentB).isGreaterThan(contentA);
        assertThat(done).isGreaterThan(contentB);
    }

    @Test
    void admitted行先于上游发送断链仍留痕() throws Exception {
        // 换成不可达渠道：准入应已落库；单候选穷尽＝GATEWAY_CHANNEL_UNAVAILABLE 显式错误（Task 9 语义）
        jdbc.update("DELETE FROM business_model_channel");
        seedChannel("http://127.0.0.1:9/v1");
        precheck(replyId + "b", "spc000000006");
        callExpectStatus(gatewayToken, replyId + "b", "req-dead",
                "{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 503);
        // 留痕判据＝先落库的调用行存在；缺省同渠道重试 1 次→两次实际尝试各独立 retry_seq（PoC-5）
        Integer traced = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-dead'",
                Integer.class);
        assertThat(traced).isEqualTo(2);
    }

    @Test
    void request_id幂等摘要一致回读不一致冲突() throws Exception {
        String body = chatBody(null);
        String first = call(gatewayToken, replyId, "req-idem", body);
        assertThat(first).contains("\"content\":\"hi\"");
        String replay = call(gatewayToken, replyId, "req-idem", body);
        assertThat(replay).contains("\"replayed\":true");
        assertThat(upstream.requestCount()).isEqualTo(1);
        // 摘要不一致 → CALL_CONFLICT
        callExpectStatus(gatewayToken, replyId, "req-idem", chatBody("不同内容"), 409);
        assertThat(upstream.requestCount()).isEqualTo(1);
    }

    private String chatBody(String extra) {
        String base = "{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\""
                + (extra == null ? "hi" : extra) + "\"}]}";
        return base;
    }

    private JsonNode upstreamBodyOf(String requestId, String thinkingJson) throws Exception {
        String inner = thinkingJson == null ? "" : "," + thinkingJson.substring(1, thinkingJson.length() - 1);
        String body = "{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]"
                + inner + "}";
        call(gatewayToken, replyId, requestId, body);
        FakeUpstreamServer.Captured last = upstream.capturedRequests().get(upstream.requestCount() - 1);
        return JSON.readTree(last.body());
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

    private void callExpectStatus(String token, String replyId, String requestId, String body, int status)
            throws Exception {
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
        assertThat(result.getResponse().getStatus()).isEqualTo(status);
    }

    private void registerDeviceAndIssueToken() throws Exception {
        gatewayToken = registerDeviceAndIssueTokenWith(accessToken);
    }

    private String registerDeviceAndIssueTokenWith(String access) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        MvcResult deviceResult = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"gw-dev\",\"platform\":\"darwin\",\"public_key\":\""
                                + Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String deviceId = com.jayway.jsonpath.JsonPath.read(
                deviceResult.getResponse().getContentAsString(), "$.device_id");
        MvcResult tokenResult = mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceId + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(
                tokenResult.getResponse().getContentAsString(), "$.token");
    }

    private void precheck(String replyId, String spaceId) throws Exception {
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"space_id\":\"" + spaceId
                                + "\",\"model_id\":\"model-a\"}"))
                .andExpect(status().isOk());
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000000w', 'model-a', 'deepseek', 0, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, 0.1, '2026-01-01 00:00:00')");
        seedProviderPrice("ppr00000000w", "deepseek", "model-a");
    }

    /** T05：供应商成本行种子（逐尝试冻结成本快照；provider 与渠道种子对齐）。 */
    private void seedProviderPrice(String id, String provider, String modelId) {
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES (?, ?, ?, 'USD', 0.27, 1.1, 0.027, 0.27,"
                        + " '2026-01-01 00:00:00') ON DUPLICATE KEY UPDATE effective_from ="
                        + " VALUES(effective_from)",
                id, provider, modelId);
    }


    private void seedChannel(String baseUrl) throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"primary\",\"provider\":\"deepseek\",\"base_url\":\""
                                + baseUrl + "\",\"api_key\":\"sk-upstream-it\","
                                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\","
                                + "\"stream\",\"enable_thinking\",\"thinking_budget\","
                                + "\"reasoning_effort\"]},"
                                + "\"model_catalog\":[{\"model_id\":\"model-a\","
                                + "\"upstream_model_id\":\"model-a-upstream\"}]}"))
                .andExpect(status().isOk());
    }

    private void seedLot(String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES ('lot00000000w', 'account', ?, 'purchase', ?, ?, '{}')",
                accountId,
                amount,
                amount);
    }
}
