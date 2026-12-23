package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.it.support.PriceSeed;
import com.uwork.server.modelgateway.adapter.model.ChannelAdapterDefinition;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.relay.service.GatewayAccessLogger;
import io.micrometer.core.instrument.MeterRegistry;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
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
 * 统一重排出口（§6.5.7）与重排输入单向计价（§5.13.2）：
 * 主链转发（自定义 /reranks 与百炼原生 rerank_url）、响应归一、用量明细 source=rerank、
 * 扣积分按输入 tokens、访问日志与指标 protocol=rerank、模型类型校验、白名单拒绝与重放。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class RerankGatewayIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String URL = "/api/v1/model-gateway/v1/reranks";
    private static final String MODEL = "deepseek/deepseek-chat-upstream";
    private static final String NATIVE_MODEL = "dashscope/qwen3-rerank";
    private static final String OPENAI_RERANK_RESPONSE =
            "{\"results\":[{\"index\":1,\"relevance_score\":0.9},{\"index\":0,\"relevance_score\":0.2}],"
                    + "\"usage\":{\"total_tokens\":1500000}}";
    private static final String NATIVE_RERANK_RESPONSE =
            "{\"request_id\":\"r-1\",\"output\":{\"results\":[{\"index\":1,\"relevance_score\":0.9},"
                    + "{\"index\":0,\"relevance_score\":0.2}]},\"usage\":{\"total_tokens\":1500000}}";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired MeterRegistry registry;
    @Autowired ChannelKeyCipher cipher;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @MockitoSpyBean ChannelAdapterService adapters;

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
        var provisioned = GatewayProvision.registerLoginDeviceToken(
                mvc, jdbc, mailBox, "rerank-user@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        accountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'rerank-user@example.com'", String.class);
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        GatewayProvision.seedChannel(mvc, jdbc, operatorToken, upstream.baseUrl());
        channelId = jdbc.queryForObject("SELECT id FROM business_model_channel", String.class);
        mvc.perform(patch("/api/v1/admin/channels/" + channelId + "/models")
                        .param("model_id", MODEL)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"capabilities\":[\"rerank\"]}"))
                .andExpect(status().isOk());
        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":100}"))
                .andExpect(status().isOk());
        publishInputOnlyPrice(MODEL, "1");
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + MODEL + "\",\"coefficient\":2,"
                                + "\"min_charge_credits\":0,\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk());
        GatewayProvision.seedLot(jdbc, "lot0000rrk01", "account", accountId, "1000", false);
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    @Test
    void 重排主链_自定义地址走reranks_响应归一_按输入计费且source为rerank() throws Exception {
        upstream.setJsonBody(OPENAI_RERANK_RESPONSE);
        GatewayProvision.precheck(mvc, accessToken, "reply-rerank-1", "sess-rerank-1", "spc000000031");

        List<String> accessLines = new java.util.ArrayList<>();
        MvcResult result = captureAccessLog(accessLines, () -> mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-rerank-1")
                        .header("X-UWork-Request-Id", "req-rerank-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"query\":\"如何重置密码\","
                                + "\"documents\":[\"a\",\"b\"],\"top_n\":1}"))
                .andExpect(status().isOk())
                .andReturn());
        JsonNode response = JSON.readTree(result.getResponse().getContentAsString());
        assertThat(result.getResponse().getContentType()).contains("application/json");
        assertThat(response.path("results").size()).isEqualTo(2);
        assertThat(response.path("results").get(0).path("index").asInt()).isEqualTo(1);
        assertThat(response.path("results").get(0).path("relevance_score").decimalValue())
                .isEqualByComparingTo("0.9");
        assertThat(response.path("usage").path("total_tokens").asLong()).isEqualTo(1_500_000L);

        FakeUpstreamServer.Captured sent = upstream.lastRequest();
        assertThat(sent.method()).isEqualTo("POST");
        assertThat(sent.path()).isEqualTo("/v1/reranks");
        assertThat(header(sent.headers(), "Authorization")).contains("Bearer sk-z");
        JsonNode sentBody = JSON.readTree(sent.body());
        assertThat(sentBody.path("model").asText()).isEqualTo("deepseek-chat-upstream");
        assertThat(sentBody.path("query").asText()).isEqualTo("如何重置密码");
        assertThat(sentBody.path("documents").size()).isEqualTo(2);
        assertThat(sentBody.path("top_n").asInt()).isEqualTo(1);
        assertThat(sentBody.has("input")).isFalse();

        Map<String, Object> call = jdbc.queryForMap(
                "SELECT status, is_stream, usage_precision, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, reasoning_tokens,"
                        + " upstream_cost, upstream_currency FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-rerank-1'");
        assertThat(call.get("status")).isEqualTo("ended");
        assertThat((Boolean) call.get("is_stream")).isFalse();
        assertThat(call.get("usage_precision")).isEqualTo("measured");
        assertThat(((Number) call.get("input_tokens")).longValue()).isEqualTo(1_500_000L);
        assertThat(((Number) call.get("output_tokens")).longValue()).isZero();
        assertThat(((Number) call.get("cache_read_tokens")).longValue()).isZero();
        assertThat(((Number) call.get("cache_write_tokens")).longValue()).isZero();
        assertThat(((Number) call.get("reasoning_tokens")).longValue()).isZero();
        assertThat((BigDecimal) call.get("upstream_cost")).isEqualByComparingTo("1.5");
        assertThat(call.get("upstream_currency")).isEqualTo("CNY");

        Map<String, Object> usage = jdbc.queryForMap(
                "SELECT source, `precision`, is_billable, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, raw_credits, charged_credits,"
                        + " platform_covered_credits FROM business_usage_record"
                        + " WHERE request_id = 'req-rerank-1'");
        assertThat(usage.get("source")).isEqualTo("rerank");
        assertThat(usage.get("precision")).isEqualTo("measured");
        assertThat((Boolean) usage.get("is_billable")).isTrue();
        assertThat(((Number) usage.get("input_tokens")).longValue()).isEqualTo(1_500_000L);
        assertThat(((Number) usage.get("output_tokens")).longValue()).isZero();
        assertThat(((Number) usage.get("cache_read_tokens")).longValue()).isZero();
        assertThat(((Number) usage.get("cache_write_tokens")).longValue()).isZero();
        // 仅输入维度计费：1.5M 输入 × 200 积分/百万 token（原价 1 × 比例 100 × 系数 2）
        assertThat((BigDecimal) usage.get("raw_credits")).isEqualByComparingTo("300");
        assertThat((BigDecimal) usage.get("charged_credits")).isEqualByComparingTo("300");
        Map<String, Object> batch = jdbc.queryForMap(
                "SELECT accrued_credits, settled_credits FROM business_settle_batch"
                        + " WHERE reply_id = 'reply-rerank-1'");
        assertThat((BigDecimal) batch.get("accrued_credits")).isEqualByComparingTo("300");
        assertThat((BigDecimal) batch.get("settled_credits")).isEqualByComparingTo("300");
        assertThat(jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot WHERE id = 'lot0000rrk01'",
                BigDecimal.class)).isEqualByComparingTo("700");
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE entry_type = 'consume'"
                        + " AND ref_id = 'req-rerank-1' AND delta = -300",
                Integer.class)).isEqualTo(1);

        assertThat(accessLines).hasSize(1);
        assertThat(accessLines.get(0)).contains("\"protocol\":\"rerank\"")
                .contains("\"outcome\":\"ended\"").contains("\"input_tokens\":1500000");
        assertThat(meterCount("uwork.gateway.call.duration", "protocol", "rerank", "outcome", "ended"))
                .isGreaterThanOrEqualTo(1);

        // 同 request_id 重放 409 BILLING_CALL_REPLAYED，不重发上游
        int beforeReplay = upstream.requestCount();
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-rerank-1")
                        .header("X-UWork-Request-Id", "req-rerank-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"query\":\"如何重置密码\","
                                + "\"documents\":[\"a\",\"b\"],\"top_n\":1}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_CALL_REPLAYED"));
        assertThat(upstream.requestCount()).isEqualTo(beforeReplay);
    }

    @Test
    void 重排主链_百炼预设走原生rerank_url并归一output_results() throws Exception {
        String nativeUrl = "http://127.0.0.1:" + portOf(upstream.baseUrl())
                + "/api/v1/services/rerank/text-rerank/text-rerank";
        ChannelAdapterDefinition real = new ChannelAdapterService(JSON).find("dashscope").orElseThrow();
        doReturn(Optional.of(new ChannelAdapterDefinition(real.provider(), real.label(),
                real.baseUrl(), real.protocol(), real.maxRetries(), real.timeoutMs(),
                real.nativeModelsUrl(), nativeUrl, "dashscope")))
                .when(adapters).find("dashscope");
        jdbc.update("INSERT INTO business_model_channel (id,name,provider,api_key_cipher,model_catalog)"
                        + " VALUES (?,?,?,?,?)", "dsrrank", "native-rerank", "dashscope",
                cipher.encrypt("sk-z"),
                "[{\"model_id\":\"" + NATIVE_MODEL + "\",\"upstream_model_id\":\"qwen3-rerank\","
                        + "\"capabilities\":[\"rerank\"]}]");
        publishInputOnlyPrice(NATIVE_MODEL, "1");
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + NATIVE_MODEL + "\",\"coefficient\":2,"
                                + "\"min_charge_credits\":0,\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk());
        upstream.setJsonBody(NATIVE_RERANK_RESPONSE);
        GatewayProvision.precheck(mvc, accessToken, "reply-rerank-2", "sess-rerank-2", "spc000000031",
                NATIVE_MODEL);

        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-rerank-2")
                        .header("X-UWork-Request-Id", "req-rerank-2")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + NATIVE_MODEL + "\",\"query\":\"如何重置密码\","
                                + "\"documents\":[\"a\",\"b\"],\"top_n\":1}"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode response = JSON.readTree(result.getResponse().getContentAsString());
        assertThat(response.path("results").get(0).path("index").asInt()).isEqualTo(1);
        assertThat(response.path("output").isMissingNode()).isTrue();
        assertThat(response.path("usage").path("total_tokens").asLong()).isEqualTo(1_500_000L);

        FakeUpstreamServer.Captured sent = upstream.lastRequest();
        assertThat(sent.path()).isEqualTo("/api/v1/services/rerank/text-rerank/text-rerank");
        JsonNode sentBody = JSON.readTree(sent.body());
        assertThat(sentBody.path("model").asText()).isEqualTo("qwen3-rerank");
        assertThat(sentBody.path("input").path("query").asText()).isEqualTo("如何重置密码");
        assertThat(sentBody.path("input").path("documents").size()).isEqualTo(2);
        assertThat(sentBody.path("parameters").path("top_n").asInt()).isEqualTo(1);
        assertThat(sentBody.has("query")).isFalse();

        Map<String, Object> usage = jdbc.queryForMap(
                "SELECT source, input_tokens, output_tokens, charged_credits"
                        + " FROM business_usage_record WHERE request_id = 'req-rerank-2'");
        assertThat(usage.get("source")).isEqualTo("rerank");
        assertThat(((Number) usage.get("input_tokens")).longValue()).isEqualTo(1_500_000L);
        assertThat(((Number) usage.get("output_tokens")).longValue()).isZero();
        assertThat((BigDecimal) usage.get("charged_credits")).isEqualByComparingTo("300");
    }

    @Test
    void 重排出口白名单与模型类型校验_非重排模型与非法形状拒绝且不触达上游() throws Exception {
        GatewayProvision.precheck(mvc, accessToken, "reply-rerank-3", "sess-rerank-3", "spc000000031");
        int before = upstream.requestCount();
        for (String body : List.of(
                "{\"model\":\"" + MODEL + "\",\"query\":\"q\",\"documents\":[\"a\"],\"stream\":true}",
                "{\"model\":\"" + MODEL + "\",\"query\":\"\",\"documents\":[\"a\"]}",
                "{\"model\":\"" + MODEL + "\",\"query\":\"q\",\"documents\":[]}",
                "{\"model\":\"" + MODEL + "\",\"query\":\"q\",\"documents\":[\"a\",1]}",
                "{\"model\":\"" + MODEL + "\",\"query\":\"q\",\"documents\":[\"a\"],\"top_n\":0}",
                "{\"model\":\"" + MODEL + "\",\"query\":\"q\",\"documents\":[\"a\"],\"top_n\":2}",
                "{\"query\":\"q\",\"documents\":[\"a\"]}",
                "{\"model\":\"" + MODEL + "\",\"query\":\"q\",\"documents\":[\"a\"],\"user\":\"u\"}")) {
            mvc.perform(post(URL)
                            .header("Authorization", "Bearer " + gatewayToken)
                            .header("X-UWork-Reply-Id", "reply-rerank-3")
                            .header("X-UWork-Request-Id", "req-rerank-bad")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        }

        // 非重排模型（对话模型）被类型校验拒绝
        mvc.perform(patch("/api/v1/admin/channels/" + channelId + "/models")
                        .param("model_id", MODEL)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"capabilities\":[\"text\"]}"))
                .andExpect(status().isOk());
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-rerank-3")
                        .header("X-UWork-Request-Id", "req-rerank-kind")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"query\":\"q\",\"documents\":[\"a\"]}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"))
                .andExpect(jsonPath("$.model_state").value("kind_mismatch"));
        assertThat(upstream.requestCount()).isEqualTo(before);
    }

    private void publishInputOnlyPrice(String modelId, String inputPrice) throws Exception {
        // 仅输入原价；非适用维度缺省由服务端归一 declared_free（§5.13.2）
        mvc.perform(post("/api/v1/admin/provider-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + modelId + "\",\"currency\":\"CNY\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"priced\","
                                + "\"input_uncached_price\":" + inputPrice + "}"))
                .andExpect(status().isOk());
    }

    private MvcResult captureAccessLog(List<String> sink,
            java.util.concurrent.Callable<MvcResult> action) throws Exception {
        ch.qos.logback.classic.Logger accessLogger =
                (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(
                        GatewayAccessLogger.LOGGER_NAME);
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

    private double meterCount(String name, String... keyValues) {
        double counters = registry.find(name).tags(keyValues).counters().stream()
                .mapToDouble(io.micrometer.core.instrument.Counter::count).sum();
        double timers = registry.find(name).tags(keyValues).timers().stream()
                .mapToLong(io.micrometer.core.instrument.Timer::count).sum();
        return counters + timers;
    }

    private static int portOf(String baseUrl) {
        java.net.URI uri = java.net.URI.create(baseUrl);
        return uri.getPort();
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
