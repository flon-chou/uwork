package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.modelgateway.channel.service.ChannelHealth;
import com.uwork.server.modelgateway.relay.service.GatewayAccessLogger;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ApiException;
import com.uwork.server.modelgateway.relay.service.ChannelRouter;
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
    @Autowired io.micrometer.core.instrument.MeterRegistry registry;
    @Autowired com.uwork.server.modelgateway.channel.service.ChannelHealth health;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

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

        double unavailableBefore = meterCount("uwork.gateway.call.duration", "outcome", "unavailable");
        List<String> access = new java.util.ArrayList<>();
        MvcResult result = captureAccessLog(access, () -> callExpectStatus(gatewayToken, replyId, "req-fo-3",
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 503));
        assertThat(result.getResponse().getContentAsString()).contains("GATEWAY_CHANNEL_UNAVAILABLE");
        Integer failedAttempts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-fo-3'"
                        + " AND status = 'failed' AND is_billable = 0",
                Integer.class);
        assertThat(failedAttempts).isEqualTo(4);
        // 尝试环终局失败同样是已准入的调用：留一行访问日志与结果指标（§6.9「每次调用一行」）
        assertThat(access).hasSize(1);
        assertThat(access.get(0)).contains("\"request_id\":\"req-fo-3\"").contains("\"outcome\":\"unavailable\"")
                .contains("\"http_status\":503").contains("\"attempts\":4").contains("\"precision\":\"unknown\"");
        assertThat(meterCount("uwork.gateway.call.duration", "outcome", "unavailable") - unavailableBefore)
                .isEqualTo(1);
    }

    @Test
    void 上游用户参数错误返回4xx不切换_摘要只回客户端零日志零审计() throws Exception {
        seedCustomChannel("first", "deepseek", upstream.baseUrl(), "openai");
        seedCustomChannel("second", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        // 上游错误原文带唯一标记：只允许出现在回给客户端的 detail 里
        String upstreamMarker = "UPSTREAM-ERR-MARKER-5d2b";
        upstream.setFailResponse(400, "{\"error\":{\"message\":\"context length exceeded: 9000 > 8192 "
                + upstreamMarker + "\",\"type\":\"invalid_request_error\"}}", java.util.Map.of());
        double rejectedBefore = meterCount("uwork.gateway.call.duration", "outcome", "rejected");
        double rejectBefore = meterCount("uwork.gateway.reject", "code", "GATEWAY_UPSTREAM_REJECTED");

        // GUARDRAIL-GW-01：全量日志事件（根 logger）与审计行都不得命中提示词或上游错误原文
        ch.qos.logback.classic.Logger root =
                (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(
                        org.slf4j.Logger.ROOT_LOGGER_NAME);
        ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> all =
                new ch.qos.logback.core.read.ListAppender<>();
        List<String> access = new java.util.ArrayList<>();
        all.start();
        root.addAppender(all);
        MvcResult result;
        try {
            result = captureAccessLog(access, () -> callExpectStatus(gatewayToken, replyId, "req-fo-4",
                    "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\""
                            + MARKER + "\"}]}", 400));
        } finally {
            root.detachAppender(all);
        }
        String payload = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(payload).contains("GATEWAY_UPSTREAM_REJECTED").contains("context length exceeded")
                .contains(upstreamMarker).contains("\"http_status\":400");
        assertThat(upstream.requestCount()).isEqualTo(1);
        Integer attempts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-fo-4'", Integer.class);
        assertThat(attempts).isEqualTo(1);
        assertThat(all.list).extracting(ch.qos.logback.classic.spi.ILoggingEvent::getFormattedMessage)
                .noneMatch(line -> line.contains(MARKER) || line.contains(upstreamMarker));
        assertThat(auditRowsContaining(MARKER)).isZero();
        assertThat(auditRowsContaining(upstreamMarker)).isZero();
        assertThat(access).hasSize(1);
        assertThat(access.get(0)).contains("\"request_id\":\"req-fo-4\"").contains("\"outcome\":\"rejected\"")
                .contains("\"http_status\":400").contains("\"attempts\":1")
                .doesNotContain(MARKER, upstreamMarker);
        assertThat(meterCount("uwork.gateway.call.duration", "outcome", "rejected") - rejectedBefore).isEqualTo(1);
        assertThat(meterCount("uwork.gateway.reject", "code", "GATEWAY_UPSTREAM_REJECTED") - rejectBefore).isEqualTo(1);
    }

    @Test
    void 上游404按渠道模型故障切换_穷尽返回404_组合冷却() throws Exception {
        String firstId = seedCustomChannel("first", "deepseek", upstream.baseUrl(), "openai");
        String secondId = seedCustomChannel("second", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        upstream.setFailResponse(404, "{\"error\":{\"message\":\"model not found\"}}", java.util.Map.of());
        double faultsBefore = meterCount("uwork.gateway.channel_fault", "reason", "model");
        double unavailableBefore = meterCount("uwork.gateway.call.duration", "outcome", "unavailable");

        List<String> access = new java.util.ArrayList<>();
        for (int round = 1; round <= 3; round++) {
            String requestId = "req-fo-404-" + round;
            MvcResult result = captureAccessLog(access, () -> callExpectStatus(gatewayToken, replyId, requestId,
                    "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 404));
            assertThat(result.getResponse().getContentAsString()).contains("GATEWAY_MODEL_NOT_FOUND");
        }
        // 404 不同渠道重试、只切换：每轮每个候选各打一次
        assertThat(upstream.requestCount()).isEqualTo(6);
        Integer failedAttempts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id LIKE 'req-fo-404-%'"
                        + " AND status = 'failed' AND is_billable = 0",
                Integer.class);
        assertThat(failedAttempts).isEqualTo(6);
        assertThat(meterCount("uwork.gateway.channel_fault", "reason", "model") - faultsBefore).isEqualTo(6);
        assertThat(meterCount("uwork.gateway.call.duration", "outcome", "unavailable") - unavailableBefore).isEqualTo(3);
        assertThat(access).hasSize(3);
        assertThat(access.get(0)).contains("\"outcome\":\"unavailable\"").contains("\"http_status\":404")
                .contains("\"attempts\":2");
        // 冷却的是渠道×模型组合：连续 3 次后该组合冷却，渠道本身对其他模型仍然健康
        assertThat(health.isCooling(firstId, "deepseek-chat-upstream")).isTrue();
        assertThat(health.isCooling(secondId, "deepseek-chat-upstream")).isTrue();
        assertThat(health.isCooling(firstId)).isFalse();
        assertThat(health.isCooling(firstId, "other-model")).isFalse();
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
            // 准入记录的首渠道必须等于实际首次发送（软件设计 §6.5.5）：健康度排序在路由阶段完成，
            // retry_seq 0 记实际先打且 401 的 bad，retry_seq 1 记切换后成功的 good
            List<Map<String, Object>> records = jdbc.queryForList(
                    "SELECT retry_seq, channel_id, status FROM business_gateway_call_record"
                            + " WHERE request_id = 'req-fo-401' ORDER BY retry_seq");
            assertThat(records).hasSize(2);
            assertThat(records.get(0)).containsEntry("channel_id", badId);
            assertThat(String.valueOf(records.get(0).get("status"))).isEqualTo("failed");
            assertThat(records.get(1)).containsEntry("channel_id", goodId);
            assertThat(String.valueOf(records.get(1).get("status"))).isEqualTo("ended");
            // 上游命中：冷却探活 1 次（good→bad 服务）＋ 正式调用 bad 1 次、good 1 次
            assertThat(bad.requestCount()).isEqualTo(2);
            assertThat(good.requestCount()).isEqualTo(1);
            // 渠道健康度仪表：鉴权故障的 bad 冷却＝0，成功的 good＝1
            assertThat(registry.find("uwork.gateway.channel_health").tag("channel", badId).gauge().value()).isZero();
            assertThat(registry.find("uwork.gateway.channel_health").tag("channel", goodId).gauge().value())
                    .isEqualTo(1.0);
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
    void 同request_id重放返回409_流式与非流式() throws Exception {
        seedCustomChannel("first", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        String body = "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}";
        call(gatewayToken, replyId, "req-fo-replay", body);
        MvcResult replayed = callExpectStatus(gatewayToken, replyId, "req-fo-replay", body, 409);
        assertThat(replayed.getResponse().getContentAsString()).contains("BILLING_CALL_REPLAYED");
        assertThat(upstream.requestCount()).isEqualTo(1);

        // 流式同样 409：不再返回 200 标记体（§6.3.3 重放契约）
        upstream.setSseScript(java.util.List.of(
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"},\"finish_reason\":null}]}\n\n",
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":1}}\n\n",
                "data: [DONE]\n\n"));
        String streamBody = "{\"model\":\"deepseek-chat\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}";
        assertThat(call(gatewayToken, replyId, "req-fo-replay-s", streamBody)).contains("[DONE]");
        int hits = upstream.requestCount();
        MvcResult replayedStream = callExpectStatus(gatewayToken, replyId, "req-fo-replay-s", streamBody, 409);
        assertThat(replayedStream.getResponse().getContentAsString()).contains("BILLING_CALL_REPLAYED");
        assertThat(upstream.requestCount()).isEqualTo(hits);
    }

    @Test
    void 指标随调用落表_拒绝_冲突_重放_结果与渠道仪表() throws Exception {
        String channelId = seedCustomChannel("metric", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        String body = "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}";
        double paramRejectBefore = meterCount("uwork.gateway.reject", "code", "GATEWAY_PARAM_REJECTED");
        double conflictBefore = meterCount("uwork.gateway.conflict");
        double replayBefore = meterCount("uwork.gateway.replay");
        double endedBefore = meterCount("uwork.gateway.call.duration", "outcome", "ended",
                "protocol", "openai", "stream", "false");
        double attemptBefore = meterCount("uwork.gateway.attempt", "outcome", "ended", "channel", channelId);

        // 未登记顶层字段 → 400，按错误码计入 reject
        callExpectStatus(gatewayToken, replyId, "req-fo-metric-x",
                "{\"model\":\"deepseek-chat\",\"messages\":[],\"top_k\":5}", 400);
        call(gatewayToken, replyId, "req-fo-metric", body);
        callExpectStatus(gatewayToken, replyId, "req-fo-metric", body, 409); // 同 id 同摘要：重放
        callExpectStatus(gatewayToken, replyId, "req-fo-metric", body.replace("\"hi\"", "\"ho\""), 409); // 同 id 异摘要：冲突

        assertThat(meterCount("uwork.gateway.reject", "code", "GATEWAY_PARAM_REJECTED") - paramRejectBefore).isEqualTo(1);
        assertThat(meterCount("uwork.gateway.conflict") - conflictBefore).isEqualTo(1);
        assertThat(meterCount("uwork.gateway.replay") - replayBefore).isEqualTo(1);
        assertThat(meterCount("uwork.gateway.call.duration", "outcome", "ended",
                "protocol", "openai", "stream", "false") - endedBefore).isEqualTo(1);
        assertThat(meterCount("uwork.gateway.attempt", "outcome", "ended", "channel", channelId) - attemptBefore).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.channel_health").tag("channel", channelId).gauge().value())
                .isEqualTo(1.0);
    }

    @Test
    void 访问日志每次调用一行且零正文() throws Exception {
        seedCustomChannel("log", "deepseek", upstream.baseUrl(), "openai");
        // SSE 帧必须以空行终止才会被逐帧解析：usage 帧真实进入归一点与访问日志（复审修正：原脚本缺换行，
        // usage 从未被解析，precision 恒为 unknown 而断言只看 [DONE]）
        upstream.setSseScript(java.util.List.of(
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"},\"finish_reason\":null}]}\n\n",
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":1}}\n\n",
                "data: [DONE]\n\n"));
        List<String> access = new java.util.ArrayList<>();
        precheck(replyId);
        captureAccessLog(access, () -> {
            String response = call(gatewayToken, replyId, "req-fo-log",
                    "{\"model\":\"deepseek-chat\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"" + MARKER + "\"}]}");
            assertThat(response).contains("[DONE]");
            return null;
        });
        assertThat(access).hasSize(1);
        String line = access.get(0);
        assertThat(line).contains("\"request_id\":\"req-fo-log\"").contains("\"outcome\":\"ended\"")
                .contains("\"http_status\":200").contains("\"attempts\":1")
                .contains("\"precision\":\"measured\"").contains("\"input_tokens\":3")
                .contains("\"output_tokens\":1").doesNotContain("\"ttfb_ms\":null")
                .doesNotContain(MARKER);
        // GUARDRAIL-GW-01：审计行同样零正文
        assertThat(auditRowsContaining(MARKER)).isZero();
    }

    /** 在访问日志 logger 上挂收集器执行一次调用：调用结果原样返回，收集到的格式化日志行写入 sink。 */
    private MvcResult captureAccessLog(List<String> sink, java.util.concurrent.Callable<MvcResult> action)
            throws Exception {
        ch.qos.logback.classic.Logger accessLogger =
                (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(
                        com.uwork.server.modelgateway.relay.service.GatewayAccessLogger.LOGGER_NAME);
        ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender =
                new ch.qos.logback.core.read.ListAppender<>();
        appender.start();
        accessLogger.addAppender(appender);
        try {
            return action.call();
        } finally {
            accessLogger.detachAppender(appender);
            appender.list.forEach(event -> sink.add(event.getFormattedMessage()));
        }
    }

    /** 指标计数（计数器取 count、计时器取次数）；同一名称同一标签组内求和。 */
    private double meterCount(String name, String... keyValues) {
        double counters = registry.find(name).tags(keyValues).counters().stream()
                .mapToDouble(io.micrometer.core.instrument.Counter::count).sum();
        double timers = registry.find(name).tags(keyValues).timers().stream()
                .mapToLong(io.micrometer.core.instrument.Timer::count).sum();
        return counters + timers;
    }

    private int auditRowsContaining(String marker) {
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE CAST(metadata AS CHAR) LIKE ?",
                Integer.class, "%" + marker + "%");
        return rows == null ? 0 : rows;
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
        GatewayProvision.precheck(mvc, accessToken, replyId, "sess-" + replyId, "spc000000007");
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
