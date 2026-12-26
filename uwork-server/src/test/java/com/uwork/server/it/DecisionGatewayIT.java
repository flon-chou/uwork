package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.it.support.PriceSeed;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.GatewayCodec;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.relay.service.GatewayAccessLogger;
import io.micrometer.core.instrument.MeterRegistry;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 网关统一决策出口（§6.5.8、ADR-044）：白名单、类型校验、systemone 上游适配、input_tokens 归一、
 * source=decision 仅输入结算、错误分流与零正文。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class DecisionGatewayIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String URL = "/api/v1/model-gateway/v1/decisions";
    private static final String DECISION_MODEL = "dashscope/decision-model";
    private static final String EMBED_MODEL = "dashscope/text-embedding-v4";
    private static final String CHAT_MODEL = "dashscope/qwen4-max";
    private static final String MARKER = "DECISION-MARKER-7a3f";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired GatewayCodec codec;
    @Autowired MeterRegistry registry;
    @MockitoSpyBean ChannelAdapterService adapters;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String gatewayToken;
    private String accountId;
    private String operatorToken;
    private String channelId;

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
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM system_model_defaults");
        jdbc.update("DELETE FROM business_model_sync_snapshot");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM system_exchange_ratio");
        PriceSeed.clear(jdbc);
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        doAnswer(invocation -> {
            ChannelRuntimeConfig real = (ChannelRuntimeConfig) invocation.callRealMethod();
            return new ChannelRuntimeConfig(real.baseUrl(), real.protocol(), real.maxRetries(),
                    real.timeoutMs(), real.rerankUrl(), upstream.baseUrl() + "/systemone");
        }).when(adapters).resolve(any(ChannelDO.class));

        var provisioned = GatewayProvision.registerLoginDeviceToken(
                mvc, jdbc, mailBox, "decision-user@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        accountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'decision-user@example.com'", String.class);
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        MvcResult created = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"decision-channel\",\"provider\":\"dashscope\",\"api_key\":\"sk-z\","
                                + "\"custom_base_url\":\"" + upstream.baseUrl() + "\","
                                + "\"custom_protocol\":\"openai\"}"))
                .andExpect(status().isOk()).andReturn();
        channelId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        mvc.perform(post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"upstream_model_id\":\"decision-model\"},"
                                + "{\"upstream_model_id\":\"qwen4-max\"},"
                                + "{\"upstream_model_id\":\"text-embedding-v4\"}]}"))
                .andExpect(status().isOk());

        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":100}"))
                .andExpect(status().isOk());
        publishProviderPrice(DECISION_MODEL);
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + DECISION_MODEL + "\",\"coefficient\":2,"
                                + "\"min_charge_credits\":0,\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk());
        GatewayProvision.seedLot(jdbc, "lot0000dec01", "account", accountId, "1000", false);
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    private void publishProviderPrice(String modelId) throws Exception {
        mvc.perform(post("/api/v1/admin/provider-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + modelId + "\",\"currency\":\"CNY\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"priced\",\"input_uncached_price\":0.6,"
                                + "\"cache_read_state\":\"not_applicable\",\"cache_read_price\":null,"
                                + "\"cache_write_state\":\"not_applicable\",\"cache_write_price\":null,"
                                + "\"output_state\":\"not_applicable\",\"output_price\":null}"))
                .andExpect(status().isOk());
    }

    private static String validBody(String model, String marker) {
        return """
                {"model":"%s",
                 "state":{"query":"%s","candidates":{"c1":"片段甲"}},
                 "questions":{
                   "q1":{"type":"noul","instructions":"判断 %s","criteria":{"true":"是","false":"否"}},
                   "q2":{"type":"choice","instructions":"选择","criteria":{"a":"描述","other":"其他"}},
                   "q3":{"type":"score","instructions":["分级"],"criteria":["低","中","高"]}
                 },
                 "image":{"data_base64":"aGVsbG8=","type":"image"}}
                """.formatted(model, marker, marker);
    }

    @Test
    void 决策主链_透传上游并将input_tokens按source_decision入账() throws Exception {
        upstream.setJsonBody("{\"answers\":{\"q1\":{\"probability\":0.9}},"
                + "\"model\":\"decision-model\",\"usage\":{\"input_tokens\":125},\"latency_ms\":12}");
        GatewayProvision.precheck(mvc, accessToken, "reply-dec-1", "sess-dec-1", "spc000000031", DECISION_MODEL);

        List<String> access = new ArrayList<>();
        List<String> allLogs = new ArrayList<>();
        MvcResult result = captureLogs(access, allLogs, () -> mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-dec-1")
                        .header("X-UWork-Request-Id", "req-dec-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(validBody(DECISION_MODEL, MARKER)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.answers.q1.probability").value(0.9))
                .andExpect(jsonPath("$.model").value("decision-model"))
                .andExpect(jsonPath("$.usage.input_tokens").value(125))
                .andExpect(jsonPath("$.latency_ms").value(12))
                .andReturn());
        assertThat(result.getResponse().getContentAsString()).contains("answers");

        FakeUpstreamServer.Captured sent = upstream.lastRequest();
        assertThat(sent.method()).isEqualTo("POST");
        assertThat(sent.path()).isEqualTo("/v1/systemone");
        assertThat(header(sent.headers(), "Authorization")).contains("Bearer sk-z");
        JsonNode sentBody = JSON.readTree(sent.body());
        assertThat(sentBody.path("model").asText()).isEqualTo("decision-model");
        assertThat(sentBody.path("state").path("query").asText()).isEqualTo(MARKER);
        assertThat(sentBody.path("state").path("candidates").path("c1").asText()).isEqualTo("片段甲");
        assertThat(sentBody.path("questions").path("q1").path("type").asText()).isEqualTo("noul");
        assertThat(sentBody.path("questions").path("q2").path("criteria").path("a").asText()).isEqualTo("描述");
        assertThat(sentBody.path("questions").path("q3").path("criteria").size()).isEqualTo(3);
        assertThat(sentBody.path("image").path("data_base64").asText()).isEqualTo("aGVsbG8=");

        // 零正文：访问日志（protocol=decisions）与全量运行日志、审计均不落 state/questions/图片/base64 标记
        assertThat(access).hasSize(1);
        assertThat(access.get(0)).contains("\"protocol\":\"decisions\"").contains("\"request_id\":\"req-dec-1\"")
                .contains("\"outcome\":\"ended\"").doesNotContain(MARKER, "片段甲", "aGVsbG8=");
        assertThat(allLogs).noneMatch(line -> line.contains(MARKER) || line.contains("片段甲")
                || line.contains("aGVsbG8="));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE CAST(metadata AS CHAR) LIKE ?",
                Integer.class, "%" + MARKER + "%")).isZero();

        Map<String, Object> call = jdbc.queryForMap(
                "SELECT status, is_stream, usage_precision, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, reasoning_tokens,"
                        + " upstream_cost, upstream_currency FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-dec-1'");
        assertThat(call.get("status")).isEqualTo("ended");
        assertThat((Boolean) call.get("is_stream")).isFalse();
        assertThat(call.get("usage_precision")).isEqualTo("measured");
        assertThat(((Number) call.get("input_tokens")).longValue()).isEqualTo(125L);
        assertThat(((Number) call.get("output_tokens")).longValue()).isZero();
        assertThat(((Number) call.get("cache_read_tokens")).longValue()).isZero();
        assertThat(((Number) call.get("cache_write_tokens")).longValue()).isZero();
        assertThat(((Number) call.get("reasoning_tokens")).longValue()).isZero();
        assertThat((BigDecimal) call.get("upstream_cost")).isEqualByComparingTo("0.000075");
        assertThat(call.get("upstream_currency")).isEqualTo("CNY");

        Map<String, Object> usage = jdbc.queryForMap(
                "SELECT source, `precision`, is_billable, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, raw_credits, charged_credits,"
                        + " platform_covered_credits FROM business_usage_record WHERE request_id = 'req-dec-1'");
        assertThat(usage.get("source")).isEqualTo("decision");
        assertThat(usage.get("precision")).isEqualTo("measured");
        assertThat((Boolean) usage.get("is_billable")).isTrue();
        assertThat(((Number) usage.get("input_tokens")).longValue()).isEqualTo(125L);
        assertThat(((Number) usage.get("output_tokens")).longValue()).isZero();
        assertThat(((Number) usage.get("cache_read_tokens")).longValue()).isZero();
        assertThat(((Number) usage.get("cache_write_tokens")).longValue()).isZero();
        // 125 / 1e6 × (0.6 × 100 × 2 = 120 积分/百万) = 0.015
        assertThat((BigDecimal) usage.get("raw_credits")).isEqualByComparingTo("0.015");
        assertThat((BigDecimal) usage.get("charged_credits")).isEqualByComparingTo("0.015");
        assertThat((BigDecimal) usage.get("platform_covered_credits")).isEqualByComparingTo("0");
        assertThat(jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot WHERE id = 'lot0000dec01'", BigDecimal.class))
                .isEqualByComparingTo("999.985");

        int beforeReplay = upstream.requestCount();
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-dec-1")
                        .header("X-UWork-Request-Id", "req-dec-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(validBody(DECISION_MODEL, MARKER)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_CALL_REPLAYED"));
        assertThat(upstream.requestCount()).isEqualTo(beforeReplay);
        assertThat(meterCount("uwork.gateway.call.duration", "protocol", "decisions") >= 1).isTrue();
    }

    @Test
    void 决策入口白名单与类型校验拒绝且零上游() throws Exception {
        GatewayProvision.precheck(mvc, accessToken, "reply-dec-2", "sess-dec-2", "spc000000031", DECISION_MODEL);
        int before = upstream.requestCount();
        StringBuilder manyQuestions = new StringBuilder(
                "{\"model\":\"" + DECISION_MODEL + "\",\"state\":\"s\",\"questions\":{");
        for (int i = 0; i < 17; i++) {
            if (i > 0) manyQuestions.append(',');
            manyQuestions.append("\"q").append(i).append("\":{\"type\":\"noul\"}");
        }
        manyQuestions.append("}}");
        StringBuilder manyChoice = new StringBuilder(
                "{\"model\":\"" + DECISION_MODEL + "\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"choice\",\"criteria\":{");
        for (int i = 0; i < 256; i++) {
            if (i > 0) manyChoice.append(',');
            manyChoice.append("\"c").append(i).append("\":\"d\"");
        }
        manyChoice.append("}}}}");
        for (String body : List.of(
                "{\"model\":\"" + DECISION_MODEL + "\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},\"stream\":true}",
                "{\"model\":\"" + DECISION_MODEL + "\",\"questions\":{\"q1\":{\"type\":\"noul\"}}}",
                manyQuestions.toString(),
                manyChoice.toString(),
                "{\"model\":\"" + DECISION_MODEL + "\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"score\",\"criteria\":[\"only\"]}}}",
                "{\"model\":\"" + DECISION_MODEL + "\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},\"image\":\"https://evil.invalid/x.png\"}",
                "{\"model\":\"" + DECISION_MODEL + "\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},\"image\":{\"url\":\"https://evil.invalid/x.png\"}}",
                "{\"model\":\"" + DECISION_MODEL + "\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},\"image\":{\"data_base64\":\"aGVsbG8=\"},\"images\":[\"data:image/png;base64,aGVsbG8=\"]}",
                "{\"model\":\"" + DECISION_MODEL + "\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},\"images\":[\"data:image/png;base64,aGVsbG8=\",\"data:image/png;base64,aGVsbG8=\",\"data:image/png;base64,aGVsbG8=\",\"data:image/png;base64,aGVsbG8=\",\"data:image/png;base64,aGVsbG8=\"]}")) {
            mvc.perform(post(URL)
                            .header("Authorization", "Bearer " + gatewayToken)
                            .header("X-UWork-Reply-Id", "reply-dec-2")
                            .header("X-UWork-Request-Id", "req-dec-bad")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        }
        assertThat(upstream.requestCount()).isEqualTo(before);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE reply_id = 'reply-dec-2'",
                Integer.class)).isZero();

        // 类型不符：向量/对话模型调决策出口 → kind_mismatch 且零上游
        for (String wrongModel : List.of(EMBED_MODEL, CHAT_MODEL)) {
            mvc.perform(post(URL)
                            .header("Authorization", "Bearer " + gatewayToken)
                            .header("X-UWork-Reply-Id", "reply-dec-2")
                            .header("X-UWork-Request-Id", "req-dec-kind")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(validBody(wrongModel, "x")))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"))
                    .andExpect(jsonPath("$.model_state").value("kind_mismatch"));
        }
        // 未登记模型 fail-closed
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-dec-2")
                        .header("X-UWork-Request-Id", "req-dec-unknown")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(validBody("dashscope/not-registered", "x")))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"));
        // 无令牌 / 缺轮归属头
        mvc.perform(post(URL)
                        .header("X-UWork-Reply-Id", "reply-dec-2")
                        .header("X-UWork-Request-Id", "req-dec-noauth")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(validBody(DECISION_MODEL, "x")))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_TOKEN_INVALID"));
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-dec-2")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(validBody(DECISION_MODEL, "x")))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_TOKEN_INVALID"));
        assertThat(upstream.requestCount()).isEqualTo(before);
    }

    @Test
    void 决策用量缺失记unknown不当零() throws Exception {
        upstream.setJsonBody("{\"answers\":{\"q1\":{\"probability\":0.5}}}");
        GatewayProvision.precheck(mvc, accessToken, "reply-dec-3", "sess-dec-3", "spc000000031", DECISION_MODEL);
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-dec-3")
                        .header("X-UWork-Request-Id", "req-dec-3")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(validBody(DECISION_MODEL, "m")))
                .andExpect(status().isOk());
        Map<String, Object> call = jdbc.queryForMap(
                "SELECT usage_precision, input_tokens, output_tokens FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-dec-3'");
        assertThat(call.get("usage_precision")).isEqualTo("unknown");
        assertThat(call.get("input_tokens")).isNull();
        Map<String, Object> usage = jdbc.queryForMap(
                "SELECT source, `precision`, input_tokens, raw_credits FROM business_usage_record"
                        + " WHERE request_id = 'req-dec-3'");
        assertThat(usage.get("source")).isEqualTo("decision");
        assertThat(usage.get("precision")).isEqualTo("unknown");
        assertThat(usage.get("input_tokens")).isNull();
        assertThat(usage.get("raw_credits")).isNull();
    }

    @Test
    void 决策上游400不重试_503最多重试一次() throws Exception {
        upstream.setFailResponse(400, "{\"error\":{\"message\":\"bad param\"}}", java.util.Map.of());
        GatewayProvision.precheck(mvc, accessToken, "reply-dec-4a", "sess-dec-4a", "spc000000031", DECISION_MODEL);
        int before400 = upstream.requestCount();
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-dec-4a")
                        .header("X-UWork-Request-Id", "req-dec-4a")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(validBody(DECISION_MODEL, "a")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_UPSTREAM_REJECTED"));
        assertThat(upstream.requestCount() - before400).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-dec-4a'",
                Integer.class)).isEqualTo(1);

        upstream.setFailStatus(503);
        GatewayProvision.precheck(mvc, accessToken, "reply-dec-4b", "sess-dec-4b", "spc000000031", DECISION_MODEL);
        int before503 = upstream.requestCount();
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-dec-4b")
                        .header("X-UWork-Request-Id", "req-dec-4b")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(validBody(DECISION_MODEL, "b")))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"));
        assertThat(upstream.requestCount() - before503).isEqualTo(2);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-dec-4b'",
                Integer.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE request_id = 'req-dec-4b'",
                Integer.class)).isZero();
    }

    @Test
    void 预检价格快照冻结已配置的默认决策模型价集() throws Exception {
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision_model_id\":\"" + DECISION_MODEL + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.decision_model_id").value(DECISION_MODEL))
                .andExpect(jsonPath("$.decision_model.available").value(true));
        mvc.perform(post("/api/v1/admin/provider-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + CHAT_MODEL + "\",\"currency\":\"CNY\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"priced\",\"input_uncached_price\":0.6,"
                                + "\"cache_read_state\":\"priced\",\"cache_read_price\":0.1,"
                                + "\"cache_write_state\":\"priced\",\"cache_write_price\":0.2,"
                                + "\"output_state\":\"priced\",\"output_price\":1.2}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + CHAT_MODEL + "\",\"coefficient\":1,"
                                + "\"min_charge_credits\":0,\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk());
        jdbc.update("INSERT INTO business_model_overlay (model_id, is_available) VALUES (?, 1)"
                + " ON DUPLICATE KEY UPDATE is_available = 1", CHAT_MODEL);
        GatewayProvision.precheck(mvc, accessToken, "reply-dec-freeze", "sess-dec-freeze",
                "spc000000031", CHAT_MODEL);
        String snapshot = jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_settle_batch WHERE reply_id = 'reply-dec-freeze'",
                String.class);
        assertThat(snapshot).contains(CHAT_MODEL, DECISION_MODEL);
    }

    private MvcResult captureLogs(List<String> access, List<String> allLogs, Callable<MvcResult> action)
            throws Exception {
        Logger accessLogger = (Logger) LoggerFactory.getLogger(GatewayAccessLogger.LOGGER_NAME);
        ListAppender<ILoggingEvent> accessAppender = new ListAppender<>();
        accessAppender.start();
        accessLogger.addAppender(accessAppender);
        Logger root = (Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME);
        ListAppender<ILoggingEvent> allAppender = new ListAppender<>();
        allAppender.start();
        root.addAppender(allAppender);
        try {
            return action.call();
        } finally {
            accessLogger.detachAppender(accessAppender);
            root.detachAppender(allAppender);
            accessAppender.list.forEach(event -> access.add(event.getFormattedMessage()));
            allAppender.list.forEach(event -> allLogs.add(event.getFormattedMessage()));
        }
    }

    private double meterCount(String name, String... keyValues) {
        double counters = registry.find(name).tags(keyValues).counters().stream()
                .mapToDouble(io.micrometer.core.instrument.Counter::count).sum();
        double timers = registry.find(name).tags(keyValues).timers().stream()
                .mapToLong(io.micrometer.core.instrument.Timer::count).sum();
        return counters + timers;
    }

    private static String header(Map<String, List<String>> headers, String name) {
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            if (entry.getKey().equalsIgnoreCase(name) && !entry.getValue().isEmpty()) {
                return entry.getValue().getFirst();
            }
        }
        return null;
    }
}
