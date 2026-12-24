package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.it.support.PriceSeed;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.GatewayCodec;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import com.uwork.server.modelgateway.channel.service.NativeModelCatalogService;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * 重排网关（§6.5.7）：白名单、描述类型校验（重排/向量/未知互斥）、DashScope 原生与自定义 /reranks 适配、
 * usage.total_tokens 归一为输入用量、source=rerank 结算与重放。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class RerankGatewayIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String URL = "/api/v1/model-gateway/v1/reranks";
    private static final String RERANK_MODEL = "dashscope/qwen3-rerank";
    private static final String EMBED_MODEL = "dashscope/text-embedding-v4";
    private static final String UNKNOWN_MODEL = "dashscope/qwen-new-unknown";
    private static final String RERANK_RESPONSE =
            "{\"output\":{\"results\":[{\"index\":1,\"relevance_score\":0.9},"
                    + "{\"index\":0,\"relevance_score\":0.1}]},"
                    + "\"usage\":{\"total_tokens\":1500000}}";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ModelSyncRepository syncSnapshots;
    @Autowired ChannelAdapterService adapters;
    @Autowired GatewayCodec codec;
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
        var provisioned = GatewayProvision.registerLoginDeviceToken(
                mvc, jdbc, mailBox, "rerank-user@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        accountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'rerank-user@example.com'", String.class);
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        MvcResult created = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"rerank-channel\",\"provider\":\"dashscope\",\"api_key\":\"sk-z\","
                                + "\"custom_base_url\":\"" + upstream.baseUrl() + "\","
                                + "\"custom_protocol\":\"openai\"}"))
                .andExpect(status().isOk()).andReturn();
        channelId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        mvc.perform(post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"upstream_model_id\":\"qwen3-rerank\"},"
                                + "{\"upstream_model_id\":\"text-embedding-v4\"},"
                                + "{\"upstream_model_id\":\"qwen-new-unknown\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.added").value(3));
        for (String upstreamId : List.of("qwen3-rerank", "text-embedding-v4", "qwen-new-unknown")) {
            JsonNode golden = goldenModel(upstreamId);
            ObjectNode parsed = (ObjectNode) JSON.valueToTree(
                    NativeModelCatalogService.parse(JSON, "dashscope", golden));
            String modelId = "dashscope/" + upstreamId;
            parsed.put("model_id", modelId);
            parsed.put("synced_at", Instant.now().toString());
            syncSnapshots.save(parsed);
        }
        // 真实快照：重排与向量 capabilities_raw 都为 ["TR"]，由登记解析用途
        assertThat(syncSnapshots.find(RERANK_MODEL).orElseThrow().path("capabilities_raw").toString())
                .isEqualTo("[\"TR\"]");
        assertThat(adapters.find("dashscope").orElseThrow().rerankUrl())
                .isEqualTo("https://dashscope.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank");

        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":100}"))
                .andExpect(status().isOk());
        publishProviderPrice(RERANK_MODEL);
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + RERANK_MODEL + "\",\"coefficient\":2,"
                                + "\"min_charge_credits\":0,\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk());
        GatewayProvision.seedLot(jdbc, "lot0000rer01", "account", accountId, "1000", false);
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    private JsonNode goldenModel(String upstreamId) throws Exception {
        try (java.io.InputStream input = getClass().getResourceAsStream(
                "/fixtures/model_metadata/dashscope-real-snapshot-2026-12.json")) {
            assertThat(input).as("脱敏真实快照黄金夹具必须存在").isNotNull();
            JsonNode root = JSON.readTree(input);
            for (JsonNode model : root.path("output").path("models")) {
                if (upstreamId.equals(model.path("model").asText())) return model;
            }
        }
        throw new IllegalStateException("黄金夹具缺少模型：" + upstreamId);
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

    @Test
    void 重排主链_按描述校验_usage_total_tokens归一输入并入账source为rerank() throws Exception {
        upstream.setJsonBody(RERANK_RESPONSE);
        GatewayProvision.precheck(mvc, accessToken, "reply-rer-1", "sess-rer-1", "spc000000031", RERANK_MODEL);

        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-rer-1")
                        .header("X-UWork-Request-Id", "req-rer-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"问题\","
                                + "\"documents\":[\"doc a\",\"doc b\"],\"top_n\":2}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.results[0].index").value(1))
                .andExpect(jsonPath("$.results[0].relevance_score").value(0.9))
                .andExpect(jsonPath("$.results[1].index").value(0))
                .andExpect(jsonPath("$.results[1].relevance_score").value(0.1))
                .andExpect(jsonPath("$.usage.total_tokens").value(1500000))
                .andReturn();
        assertThat(result.getResponse().getContentAsString()).contains("results");

        FakeUpstreamServer.Captured sent = upstream.lastRequest();
        assertThat(sent.method()).isEqualTo("POST");
        assertThat(sent.path()).isEqualTo("/v1/reranks");
        assertThat(header(sent.headers(), "Authorization")).contains("Bearer sk-z");
        JsonNode sentBody = JSON.readTree(sent.body());
        assertThat(sentBody.path("model").asText()).isEqualTo("qwen3-rerank");
        assertThat(sentBody.path("query").asText()).isEqualTo("问题");
        assertThat(sentBody.path("documents").get(0).asText()).isEqualTo("doc a");
        assertThat(sentBody.path("top_n").asInt()).isEqualTo(2);

        Map<String, Object> providerRow = jdbc.queryForMap(
                "SELECT billing_profile, cache_read_state, cache_write_state, output_state"
                        + " FROM business_provider_price_version WHERE model_id = ? ORDER BY rate_version DESC LIMIT 1",
                RERANK_MODEL);
        assertThat(providerRow.get("billing_profile")).isEqualTo("rerank_input");
        assertThat(providerRow.get("cache_read_state")).isEqualTo("not_applicable");
        assertThat(providerRow.get("output_state")).isEqualTo("not_applicable");

        Map<String, Object> call = jdbc.queryForMap(
                "SELECT status, is_stream, usage_precision, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, reasoning_tokens,"
                        + " upstream_cost, upstream_currency FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-rer-1'");
        assertThat(call.get("status")).isEqualTo("ended");
        assertThat((Boolean) call.get("is_stream")).isFalse();
        assertThat(call.get("usage_precision")).isEqualTo("measured");
        assertThat(((Number) call.get("input_tokens")).longValue()).isEqualTo(1_500_000L);
        assertThat(((Number) call.get("output_tokens")).longValue()).isZero();
        assertThat(((Number) call.get("cache_read_tokens")).longValue()).isZero();
        assertThat(((Number) call.get("cache_write_tokens")).longValue()).isZero();
        assertThat(((Number) call.get("reasoning_tokens")).longValue()).isZero();
        assertThat((BigDecimal) call.get("upstream_cost")).isEqualByComparingTo("0.9");
        assertThat(call.get("upstream_currency")).isEqualTo("CNY");

        Map<String, Object> usage = jdbc.queryForMap(
                "SELECT source, `precision`, is_billable, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, raw_credits, charged_credits,"
                        + " platform_covered_credits FROM business_usage_record WHERE request_id = 'req-rer-1'");
        assertThat(usage.get("source")).isEqualTo("rerank");
        assertThat(usage.get("precision")).isEqualTo("measured");
        assertThat((Boolean) usage.get("is_billable")).isTrue();
        assertThat(((Number) usage.get("input_tokens")).longValue()).isEqualTo(1_500_000L);
        assertThat(((Number) usage.get("output_tokens")).longValue()).isZero();
        assertThat(((Number) usage.get("cache_read_tokens")).longValue()).isZero();
        assertThat(((Number) usage.get("cache_write_tokens")).longValue()).isZero();
        // 1.5M 输入 × (0.6 × 100 × 2 = 120 积分/百万) = 180
        assertThat((BigDecimal) usage.get("raw_credits")).isEqualByComparingTo("180");
        assertThat((BigDecimal) usage.get("charged_credits")).isEqualByComparingTo("180");
        assertThat((BigDecimal) usage.get("platform_covered_credits")).isEqualByComparingTo("0");
        Map<String, Object> batch = jdbc.queryForMap(
                "SELECT accrued_credits, settled_credits FROM business_settle_batch WHERE reply_id = 'reply-rer-1'");
        assertThat((BigDecimal) batch.get("accrued_credits")).isEqualByComparingTo("180");
        assertThat((BigDecimal) batch.get("settled_credits")).isEqualByComparingTo("180");
        assertThat(jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot WHERE id = 'lot0000rer01'", BigDecimal.class))
                .isEqualByComparingTo("820");

        int beforeReplay = upstream.requestCount();
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-rer-1")
                        .header("X-UWork-Request-Id", "req-rer-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"问题\","
                                + "\"documents\":[\"doc a\",\"doc b\"],\"top_n\":2}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_CALL_REPLAYED"));
        assertThat(upstream.requestCount()).isEqualTo(beforeReplay);
    }

    @Test
    void 类型互斥与unknown模型fail_closed且默认重排校验用途() throws Exception {
        GatewayProvision.precheck(mvc, accessToken, "reply-rer-2", "sess-rer-2", "spc000000031", RERANK_MODEL);
        int before = upstream.requestCount();
        // 向量模型不能调重排出口
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-rer-2")
                        .header("X-UWork-Request-Id", "req-rer-kind-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + EMBED_MODEL + "\",\"query\":\"q\",\"documents\":[\"d\"]}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"))
                .andExpect(jsonPath("$.model_state").value("kind_mismatch"));
        // 重排模型不能调嵌入出口
        mvc.perform(post("/api/v1/model-gateway/v1/embeddings")
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-rer-2")
                        .header("X-UWork-Request-Id", "req-rer-kind-2")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + RERANK_MODEL + "\",\"input\":\"x\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"))
                .andExpect(jsonPath("$.model_state").value("kind_mismatch"));
        // 真实 TR 快照的未登记模型 fail-closed，不回落 chat/rerank
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-rer-2")
                        .header("X-UWork-Request-Id", "req-rer-unknown")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + UNKNOWN_MODEL + "\",\"query\":\"q\",\"documents\":[\"d\"]}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"));
        // 无令牌拒绝
        mvc.perform(post(URL)
                        .header("X-UWork-Reply-Id", "reply-rer-2")
                        .header("X-UWork-Request-Id", "req-rer-noauth")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"q\",\"documents\":[\"d\"]}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_TOKEN_INVALID"));
        assertThat(upstream.requestCount()).isEqualTo(before);

        // 默认重排模型只接受 purpose=rerank 且 profile=rerank_input
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"rerank_model_id\":\"" + EMBED_MODEL + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"rerank_model_id\":\"" + UNKNOWN_MODEL + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"rerank_model_id\":\"" + RERANK_MODEL + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL));
        mvc.perform(get("/api/v1/model-defaults")
                        .header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL));
    }

    @Test
    void 重排白名单与top_n校验拒绝且不触达上游() throws Exception {
        GatewayProvision.precheck(mvc, accessToken, "reply-rer-3", "sess-rer-3", "spc000000031", RERANK_MODEL);
        int before = upstream.requestCount();
        for (String body : List.of(
                "{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"q\",\"documents\":[\"d\"],\"stream\":true}",
                "{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"\",\"documents\":[\"d\"]}",
                "{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"q\",\"documents\":[]}",
                "{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"q\",\"documents\":[1]}",
                "{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"q\",\"documents\":[\"d\"],\"top_n\":0}",
                "{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"q\",\"documents\":[\"d\"],\"top_n\":2}",
                "{\"model\":\"" + RERANK_MODEL + "\",\"query\":\"q\",\"documents\":[\"d\"],\"top_n\":\"1\"}",
                "{\"query\":\"q\",\"documents\":[\"d\"]}")) {
            mvc.perform(post(URL)
                            .header("Authorization", "Bearer " + gatewayToken)
                            .header("X-UWork-Reply-Id", "reply-rer-3")
                            .header("X-UWork-Request-Id", "req-rer-bad")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        }
        assertThat(upstream.requestCount()).isEqualTo(before);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE reply_id = 'reply-rer-3'",
                Integer.class)).isZero();
    }

    private static String header(Map<String, List<String>> headers, String name) {
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            if (entry.getKey().equalsIgnoreCase(name) && !entry.getValue().isEmpty()) {
                return entry.getValue().getFirst();
            }
        }
        return null;
    }

    @Test
    void 原生DashScope重排请求编码契约() throws Exception {
        var request = codec.decodeRerank("""
                {"model":"dashscope/qwen3-rerank","query":"q","documents":["d1","d2"],"top_n":1}
                """.getBytes(StandardCharsets.UTF_8));
        JsonNode nativeBody = JSON.readTree(codec.encodeRerankUpstream(request, "qwen3-rerank", true));
        assertThat(nativeBody.path("model").asText()).isEqualTo("qwen3-rerank");
        assertThat(nativeBody.path("input").path("query").asText()).isEqualTo("q");
        assertThat(nativeBody.path("input").path("documents").get(1).asText()).isEqualTo("d2");
        assertThat(nativeBody.path("parameters").path("top_n").asInt()).isEqualTo(1);
        JsonNode customBody = JSON.readTree(codec.encodeRerankUpstream(request, "qwen3-rerank", false));
        assertThat(customBody.path("model").asText()).isEqualTo("qwen3-rerank");
        assertThat(customBody.path("query").asText()).isEqualTo("q");
        assertThat(customBody.path("top_n").asInt()).isEqualTo(1);
    }
}
