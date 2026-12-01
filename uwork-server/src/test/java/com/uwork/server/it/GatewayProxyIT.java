package com.uwork.server.it;

import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.common.ShortId;
import com.uwork.server.common.ChannelKeyCipher;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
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

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired com.uwork.server.modelgateway.channel.dao.ChannelRepository channels;
    @Autowired ChannelKeyCipher channelKeyCipher;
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
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_model_time_band");
        jdbc.update("DELETE FROM business_provider_price");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        accessToken = GatewayProvision.seedAccountAndLogin(mvc, jdbc, "gateway-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        seedPrice();
        registerDeviceAndIssueToken();
        seedChannel(upstream.baseUrl());
        GatewayProvision.seedOverlay(jdbc, "deepseek-chat");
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
    void 下架模型新调用返回404且上游零请求() throws Exception {
        int before = upstream.requestCount();
        jdbc.update("UPDATE business_model_overlay SET is_available = 0 WHERE model_id = 'deepseek-chat'");

        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", "req-down")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(chatBody(null)))
                .andExpect(status().isNotFound())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.code")
                        .value("GATEWAY_MODEL_NOT_FOUND"));

        assertThat(upstream.requestCount()).isEqualTo(before);
        Integer records = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-down'",
                Integer.class);
        assertThat(records).isZero();
    }

    @Test
    void 无预检轮伪造归属closed重放各拒绝且上游零请求() throws Exception {
        callExpectStatus(gatewayToken, "reply-missing", "req-noround", chatBody(null), 409);
        assertThat(upstream.requestCount()).isZero();

        // 伪造归属：他人令牌打本账号轮
        String otherAccess = GatewayProvision.seedAccountAndLogin(mvc, jdbc, "gateway-other@example.com");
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
        assertThat(body1.path("model").asText()).isEqualTo("deepseek-chat-upstream");
        assertThat(body1.path("messages").isArray()).isTrue();
    }

    @Test
    void admittedFirstChannelMatchesActualUpstreamAcrossRandomCandidates() throws Exception {
        FakeUpstreamServer backup = FakeUpstreamServer.start();
        try {
            GatewayProvision.seedChannel(mvc, jdbc, operatorToken, backup.baseUrl());
            String primaryId = jdbc.queryForObject(
                    "SELECT id FROM business_model_channel WHERE custom_base_url = ?",
                    String.class, upstream.baseUrl());
            String backupId = jdbc.queryForObject(
                    "SELECT id FROM business_model_channel WHERE custom_base_url = ?",
                    String.class, backup.baseUrl());
            for (int i = 0; i < 12; i++) {
                int primaryBefore = upstream.requestCount();
                int backupBefore = backup.requestCount();
                String requestId = "req-candidate-" + i;
                call(gatewayToken, replyId, requestId, chatBody(null));
                boolean primaryHit = upstream.requestCount() == primaryBefore + 1;
                boolean backupHit = backup.requestCount() == backupBefore + 1;
                assertThat(primaryHit ^ backupHit).as("每个请求只发送一个首候选").isTrue();
                String actualChannelId = primaryHit ? primaryId : backupId;
                var record = jdbc.queryForMap(
                        "SELECT channel_id, upstream_model_id FROM business_gateway_call_record"
                                + " WHERE request_id = ? AND retry_seq = 0",
                        requestId);
                assertThat(record.get("channel_id")).isEqualTo(actualChannelId);
                assertThat(record.get("upstream_model_id")).isEqualTo("deepseek-chat-upstream");
            }
        } finally {
            backup.stop();
        }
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
                        + " effective_from) VALUES ('prc0000000b2', 'deepseek-reasoner', 'deepseek', 0, 1,"
                        + " 0.21, 0.84, 0, 0, 0, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE input_credits_per_ktok = VALUES(input_credits_per_ktok)");
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr0000000b2', 'deepseek', 'deepseek-reasoner', 'USD',"
                        + " 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)");
        // 渠道目录登记 deepseek-reasoner 映射（严格身份 P-3）
        String channelId = jdbc.queryForObject(
                "SELECT id FROM business_model_channel LIMIT 1", String.class);
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"model_id\":\"deepseek-reasoner\","
                                + "\"upstream_model_id\":\"deepseek-reasoner-upstream\"}]}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .status().isOk());
        GatewayProvision.seedOverlay(jdbc, "deepseek-reasoner");
        String replyB = replyId + "-pb";
        precheck(replyB, "spc000000005");
        String body = "{\"model\":\"deepseek-reasoner\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}";
        call(gatewayToken, replyB, "req-bprice", body);

        // record 快照=B 模型不可变子集＋供应商成本（price_id 可追溯）
        String recordSnapshot = jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-bprice' AND retry_seq = 0",
                String.class);
        assertThat(recordSnapshot).contains("\"deepseek-reasoner\"").doesNotContain("\"deepseek-chat\"");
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
        String body = "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],"
                + "\"future_vendor_param\":true}";
        callExpectStatus(gatewayToken, replyId, "req-reject-1", body, 400);
        // n 已随白名单即 DTO 字段面放行（GoldenRequestIT 覆盖已登记字段）；此处仍断言未知字段拒绝
        String withUnsupported = "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],"
                + "\"top_k\":40}";
        jdbc.update("UPDATE business_model_channel SET custom_base_url = NULL, custom_protocol = NULL");
        callExpectStatus(gatewayToken, replyId, "req-reject-2", withUnsupported, 400);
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
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"stream\":true}");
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
        channels.insert(new ChannelDO(
                ShortId.next(), "it-dead", "deepseek",
                "http://127.0.0.1:9/v1", "openai", channelKeyCipher.encrypt("sk-z"),
                "[{\"model_id\":\"deepseek-chat\","
                        + "\"upstream_model_id\":\"deepseek-chat-upstream\"}]",
                "active", null, null, null, null, null));
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok,"
                        + " cache_write_per_mtok, effective_from) VALUES ('pprdead00001',"
                        + " 'deepseek', 'deepseek-chat', 'USD', 0.27, 1.1, 0.027, 0.27,"
                        + " '2026-01-01 00:00:00') ON DUPLICATE KEY UPDATE effective_from ="
                        + " VALUES(effective_from)");
        precheck(replyId + "b", "spc000000006");
        callExpectStatus(gatewayToken, replyId + "b", "req-dead",
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 503);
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
        MvcResult replay = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", "req-idem")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andReturn();
        if (replay.getRequest().isAsyncStarted()) {
            replay = mvc.perform(asyncDispatch(replay)).andReturn();
        }
        assertThat(replay.getResponse().getStatus()).isEqualTo(409);
        assertThat(replay.getResponse().getContentAsString()).contains("BILLING_CALL_REPLAYED");
        assertThat(upstream.requestCount()).isEqualTo(1);
        // 摘要不一致 → CALL_CONFLICT
        callExpectStatus(gatewayToken, replyId, "req-idem", chatBody("不同内容"), 409);
        assertThat(upstream.requestCount()).isEqualTo(1);
    }

    /** T06 守卫-1（F15）：闩锁流第一条带累计 usage 后暂停——观测须在 EOF 前落库并标停，
     * 并发第二调用在轮停止后拒绝、上游零新增；放行闩锁后第一条允许收尾。 */
    @org.junit.jupiter.api.Test
    void 流中观测耗尽实时阻断后续调用且首条允许收尾() throws Exception {
        // setup 已种 1000 余额：清零后以 0.01 余额构造流中耗尽场景
        jdbc.update("UPDATE business_credit_lot SET remaining = 0 WHERE owner_type = 'account'");
        GatewayProvision.seedLot(jdbc, "lot00000gw01", "account", accountId, "0.01", false);
        java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        upstream.setLatchScript(
                List.of("data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}],"
                        + "\"usage\":{\"prompt_tokens\":10000,\"completion_tokens\":2000}}\n\n"),
                List.of("data: {\"choices\":[{\"delta\":{\"content\":\"b\"}}]}\n\n", "data: [DONE]\n\n"),
                latch);
        MvcResult first = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", "req-stream-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"stream\":true}"))
                .andReturn();
        try {
            // 确定性等待：轮询停止位落库（观测 27.2 > 余额 0.01 即守卫标停），不猜竞争窗口
            awaitStopReason(replyId, "credit_exhausted");
            // 首条未 EOF 时，并发第二调用已拒绝且上游零新增
            callExpectStatus(gatewayToken, replyId, "req-stream-2", chatBody(null), 409);
            assertThat(upstream.requestCount())
                    .as("流中阻断后上游不得新增请求").isEqualTo(1);
        } finally {
            latch.countDown(); // 无论红绿放行首条流收尾，避免悬挂
        }
        MvcResult done = mvc.perform(asyncDispatch(first)).andReturn();
        assertThat(done.getResponse().getStatus()).isEqualTo(200);
        assertThat(done.getResponse().getContentAsString(StandardCharsets.UTF_8)).contains("[DONE]");
        // 首条允许收尾并按 L5 语义结算：实扣封顶 0.01、尾差平台承担
        var batch = jdbc.queryForMap(
                "SELECT settled_credits, platform_covered_credits FROM business_settle_batch"
                        + " WHERE reply_id = ?",
                replyId);
        assertThat(new java.math.BigDecimal(String.valueOf(batch.get("settled_credits"))))
                .isEqualByComparingTo("0.01");
        assertThat(new java.math.BigDecimal(String.valueOf(batch.get("platform_covered_credits"))))
                .isEqualByComparingTo("27.19");
        assertThat(upstream.requestCount()).isEqualTo(1);
    }

    /** T06 守卫-4（F17 先检查后插入空档）：相同 request_id 并发投递——恰一次真实发送，
     * 另一方回放标记；相同 ID 改正文并发投递——冲突拒绝。不允许 500 兜底。 */
    @org.junit.jupiter.api.Test
    void 相同request_id并发投递恰一次真实发送() throws Exception {
        int pairs = 12;
        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newFixedThreadPool(pairs * 2);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        java.util.List<java.util.concurrent.Future<int[]>> outcomes = new java.util.ArrayList<>();
        String body = chatBody(null);
        for (int i = 0; i < pairs; i++) {
            final String requestId = "req-race-" + i;
            final String token = gatewayToken;
            final String reply = replyId;
            final String payload = body;
            for (int side = 0; side < 2; side++) {
                outcomes.add(pool.submit(() -> {
                    start.await();
                    MvcResult result = mvc.perform(post(URL)
                                    .header("Authorization", "Bearer " + token)
                                    .header("X-UWork-Reply-Id", reply)
                                    .header("X-UWork-Request-Id", requestId)
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content(payload))
                            .andReturn();
                    if (result.getRequest().isAsyncStarted()) {
                        result = mvc.perform(asyncDispatch(result)).andReturn();
                    }
                    return new int[] {result.getResponse().getStatus()};
                }));
            }
        }
        start.countDown();
        int ok = 0;
        int conflicts = 0;
        int other = 0;
        for (var future : outcomes) {
            int status = future.get(60, java.util.concurrent.TimeUnit.SECONDS)[0];
            if (status == 200) {
                ok++;
            } else if (status == 409) {
                conflicts++;
            } else {
                other++;
            }
        }
        pool.shutdownNow();
        // 同 request_id 同内容并发：一方真实发送（200）、另一方显式重放拒绝（409 BILLING_CALL_REPLAYED，
        // §6.3.3 重放契约）；禁 500 兜底
        assertThat(other).as("并发同 ID 不允许 500 兜底（先检查后插入空档）").isZero();
        assertThat(ok).isEqualTo(pairs);
        assertThat(conflicts).isEqualTo(pairs);
        // 上游真实发送恰每对一次（同一实际尝试不重复发送）
        assertThat(upstream.requestCount()).isEqualTo(pairs);
    }

    /** T06 守卫-4 冲突分支：相同 request_id 改正文并发投递——恰一方发送，另一方 409 冲突。 */
    @org.junit.jupiter.api.Test
    void 相同request_id改正文并发投递冲突拒绝() throws Exception {
        int pairs = 12;
        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newFixedThreadPool(pairs * 2);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        java.util.List<java.util.concurrent.Future<Integer>> outcomes = new java.util.ArrayList<>();
        for (int i = 0; i < pairs; i++) {
            final String requestId = "req-conflict-" + i;
            final String token = gatewayToken;
            final String reply = replyId;
            final String bodyA = chatBody("内容A-" + i);
            final String bodyB = chatBody("内容B-" + i);
            outcomes.add(pool.submit(() -> {
                start.await();
                MvcResult result = mvc.perform(post(URL)
                                .header("Authorization", "Bearer " + token)
                                .header("X-UWork-Reply-Id", reply)
                                .header("X-UWork-Request-Id", requestId)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(bodyA))
                        .andReturn();
                if (result.getRequest().isAsyncStarted()) {
                    result = mvc.perform(asyncDispatch(result)).andReturn();
                }
                return result.getResponse().getStatus();
            }));
            outcomes.add(pool.submit(() -> {
                start.await();
                MvcResult result = mvc.perform(post(URL)
                                .header("Authorization", "Bearer " + token)
                                .header("X-UWork-Reply-Id", reply)
                                .header("X-UWork-Request-Id", requestId)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(bodyB))
                        .andReturn();
                if (result.getRequest().isAsyncStarted()) {
                    result = mvc.perform(asyncDispatch(result)).andReturn();
                }
                return result.getResponse().getStatus();
            }));
        }
        start.countDown();
        int sends = 0;
        int conflicts = 0;
        int other = 0;
        for (var future : outcomes) {
            int status = future.get(60, java.util.concurrent.TimeUnit.SECONDS);
            if (status == 200) {
                sends++;
            } else if (status == 409) {
                conflicts++;
            } else {
                other++;
            }
        }
        pool.shutdownNow();
        assertThat(other).as("并发改正文不允许 500 兜底").isZero();
        assertThat(sends).isEqualTo(pairs); // 每对恰一方真实发送
        assertThat(conflicts).isEqualTo(pairs); // 每对另一方 409 CALL_CONFLICT
        assertThat(upstream.requestCount()).isEqualTo(pairs);
    }

    /** 轮询等待轮停止位落库（守卫-1 确定性等待；超时即 F15 红因）。 */
    private void awaitStopReason(String reply, String expected) throws Exception {
        long deadline = System.currentTimeMillis() + 10_000;
        while (System.currentTimeMillis() < deadline) {
            java.util.List<String> reasons = jdbc.queryForList(
                    "SELECT stop_reason FROM business_settle_batch WHERE reply_id = ?", String.class, reply);
            if (!reasons.isEmpty() && expected.equals(reasons.get(0))) {
                return;
            }
            Thread.sleep(25);
        }
        throw new AssertionError("流中观测未在 EOF 前落库（stop_reason 未出现：" + expected + "）");
    }

    private String chatBody(String extra) {
        String base = "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\""
                + (extra == null ? "hi" : extra) + "\"}]}";
        return base;
    }

    private JsonNode upstreamBodyOf(String requestId, String thinkingJson) throws Exception {
        String inner = thinkingJson == null ? "" : "," + thinkingJson.substring(1, thinkingJson.length() - 1);
        String body = "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]"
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
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + spaceId
                                + "\",\"model_id\":\"deepseek-chat\"}"))
                .andExpect(status().isOk());
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000000w', 'deepseek-chat', 'deepseek', 0, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, 0.1, '2026-01-01 00:00:00')");
        seedProviderPrice("ppr00000000w", "deepseek", "deepseek-chat");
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
        GatewayProvision.seedChannel(mvc, jdbc, operatorToken, baseUrl);
        channels.patch(
                jdbc.queryForObject("SELECT id FROM business_model_channel", String.class),
                null, null, null, null,
                "[{\"model_id\":\"deepseek-chat\",\"upstream_model_id\":\"deepseek-chat-upstream\"}]",
                null);
        jdbc.update("UPDATE business_model_channel SET custom_base_url = NULL, custom_protocol = NULL");
        // 该用例只验证字段拒绝；其余用例仍使用本地自定义渠道。
        jdbc.update("UPDATE business_model_channel SET custom_base_url = ?, custom_protocol = 'openai'",
                upstream.baseUrl());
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
