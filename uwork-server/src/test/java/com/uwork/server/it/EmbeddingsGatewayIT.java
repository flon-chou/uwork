package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.it.support.PriceSeed;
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
 * 统一嵌入出口（§6.5.6、ADR-031）与向量模型计价（§5.13.2、§6.5.7 纠正版）：
 * 真实百炼 TR 快照（capabilities_raw=["TR"]、embedding_dimensions 空）由模型描述解析为 embedding；
 * 维度规格来自登记默认值/允许值，运营只能从允许值选择；价格仅输入适用（其余 not_applicable）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class EmbeddingsGatewayIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String URL = "/api/v1/model-gateway/v1/embeddings";
    private static final String MODEL = "dashscope/text-embedding-v4";
    private static final String NEW_EMBED = "dashscope/new-embed";
    private static final String EMBEDDING_RESPONSE =
            "{\"object\":\"list\",\"data\":[{\"object\":\"embedding\",\"embedding\":[0.1,0.2],\"index\":0}],"
                    + "\"model\":\"text-embedding-v4\",\"usage\":{\"prompt_tokens\":1500000,"
                    + "\"total_tokens\":1500000}}";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ModelSyncRepository syncSnapshots;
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
                mvc, jdbc, mailBox, "emb-user@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        accountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'emb-user@example.com'", String.class);
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        // 经接口建 dashscope 自定义地址渠道并添加真实向量模型
        MvcResult created = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"emb-channel\",\"provider\":\"dashscope\",\"api_key\":\"sk-z\","
                                + "\"custom_base_url\":\"" + upstream.baseUrl() + "\","
                                + "\"custom_protocol\":\"openai\"}"))
                .andExpect(status().isOk()).andReturn();
        channelId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        mvc.perform(post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"upstream_model_id\":\"text-embedding-v4\"},"
                                + "{\"upstream_model_id\":\"new-embed\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.added").value(2));
        // 真实快照黄金夹具：capabilities_raw=["TR"]、embedding_dimensions 为空、价目含 embedding_token/batch
        JsonNode golden = goldenModel("text-embedding-v4");
        ObjectNode parsed = (ObjectNode) JSON.valueToTree(
                NativeModelCatalogService.parse(JSON, "dashscope", golden));
        parsed.put("model_id", MODEL);
        parsed.put("synced_at", Instant.now().toString());
        syncSnapshots.save(parsed);

        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":100}"))
                .andExpect(status().isOk());
        // 价格仅输入适用；其余三维显式 not_applicable（不得写成 declared_free）
        publishProviderPrice(MODEL, "priced", "1", "not_applicable", "not_applicable", "not_applicable");
        publishModelPrice(MODEL, "2026-01-01T00:00:00Z");
        mvc.perform(put("/api/v1/admin/models/defaults")
                        .param("model_id", MODEL)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":null}"))
                .andExpect(status().isOk());
        GatewayProvision.seedLot(jdbc, "lot0000emb01", "account", accountId, "1000", false);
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

    @Test
    void 向量模型无需上架_目录按描述下发且可设为平台默认() throws Exception {
        jdbc.update("DELETE FROM business_model_overlay WHERE model_id = ?", MODEL);
        // 即使上游列残留维度值，描述解析也不读取未登记的 model_info.embedding_dimensions
        jdbc.update("UPDATE business_model_sync_snapshot SET embedding_dimensions = 768 WHERE model_id = ?", MODEL);

        var snapshot = syncSnapshots.find(MODEL).orElseThrow();
        assertThat(snapshot.path("capabilities_raw").toString()).isEqualTo("[\"TR\"]");
        assertThat(snapshot.path("capabilities_norm").toString()).isEqualTo("[\"embedding\"]");

        mvc.perform(get("/api/v1/admin/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].state").value("ready"))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].default_state").value("ready"))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].is_available").value(false))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].model_purpose").value("embedding"))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].billing_profile").value("embedding_input"))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].dimension_default").value(1024))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].effective_dimension").value(1024))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].provider_price.billing_profile")
                        .value("embedding_input"))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].provider_price.cache_read_state")
                        .value("not_applicable"));
        mvc.perform(get("/api/v1/models").header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].is_available").value(true))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].model_purpose").value("embedding"))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].billing_profile").value("embedding_input"))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].embedding_dimension_default").value(1024))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].embedding_dimensions").value(1024));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"embedding_model_id\":\"" + MODEL + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.embedding_model_id").value(MODEL))
                .andExpect(jsonPath("$.rerank_model_id").value(nullValue()));
    }

    @Test
    void 嵌入主链_仅openai渠道_按输入计价且明细来源embedding_目录下发能力标签() throws Exception {
        upstream.setJsonBody(EMBEDDING_RESPONSE);
        GatewayProvision.precheck(mvc, accessToken, "reply-emb-1", "sess-emb-1", "spc000000031", MODEL);

        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-emb-1")
                        .header("X-UWork-Request-Id", "req-emb-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"input\":[\"a\",\"b\"],"
                                + "\"encoding_format\":\"float\",\"dimensions\":4}"))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(result.getResponse().getContentAsString()).contains("\"data\"");

        FakeUpstreamServer.Captured sent = upstream.lastRequest();
        assertThat(sent.method()).isEqualTo("POST");
        assertThat(sent.path()).isEqualTo("/v1/embeddings");
        assertThat(header(sent.headers(), "Authorization")).contains("Bearer sk-z");
        JsonNode sentBody = JSON.readTree(sent.body());
        assertThat(sentBody.path("model").asText()).isEqualTo("text-embedding-v4");
        assertThat(sentBody.path("input").get(0).asText()).isEqualTo("a");
        assertThat(sentBody.path("encoding_format").asText()).isEqualTo("float");
        assertThat(sentBody.path("dimensions").asInt()).isEqualTo(4);

        Map<String, Object> providerRow = jdbc.queryForMap(
                "SELECT billing_profile, cache_read_state, cache_write_state, output_state"
                        + " FROM business_provider_price_version WHERE model_id = ? ORDER BY rate_version DESC LIMIT 1",
                MODEL);
        assertThat(providerRow.get("billing_profile")).isEqualTo("embedding_input");
        assertThat(providerRow.get("cache_read_state")).isEqualTo("not_applicable");
        assertThat(providerRow.get("output_state")).isEqualTo("not_applicable");

        Map<String, Object> call = jdbc.queryForMap(
                "SELECT status, is_stream, usage_precision, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, reasoning_tokens,"
                        + " upstream_cost, upstream_currency FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-emb-1'");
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
                        + " WHERE request_id = 'req-emb-1'");
        assertThat(usage.get("source")).isEqualTo("embedding");
        assertThat(usage.get("precision")).isEqualTo("measured");
        assertThat((Boolean) usage.get("is_billable")).isTrue();
        assertThat(((Number) usage.get("input_tokens")).longValue()).isEqualTo(1_500_000L);
        assertThat(((Number) usage.get("output_tokens")).longValue()).isZero();
        assertThat(((Number) usage.get("cache_read_tokens")).longValue()).isZero();
        assertThat(((Number) usage.get("cache_write_tokens")).longValue()).isZero();
        // 仅输入维度计费：1.5M 输入 × 200 积分/百万 token（原价 1 × 比例 100 × 系数 2）
        assertThat((BigDecimal) usage.get("raw_credits")).isEqualByComparingTo("300");
        assertThat((BigDecimal) usage.get("charged_credits")).isEqualByComparingTo("300");
        assertThat((BigDecimal) usage.get("platform_covered_credits")).isEqualByComparingTo("0");
        Map<String, Object> batch = jdbc.queryForMap(
                "SELECT accrued_credits, settled_credits FROM business_settle_batch"
                        + " WHERE reply_id = 'reply-emb-1'");
        assertThat((BigDecimal) batch.get("accrued_credits")).isEqualByComparingTo("300");
        assertThat((BigDecimal) batch.get("settled_credits")).isEqualByComparingTo("300");
        assertThat(jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot WHERE id = 'lot0000emb01'",
                BigDecimal.class)).isEqualByComparingTo("700");

        mvc.perform(get("/api/v1/models").header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].is_available").value(true))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].model_purpose").value("embedding"))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].embedding_dimensions").value(1024))
                .andExpect(jsonPath("$[?(@.model_id=='" + MODEL + "')].capabilities[0]").value("embedding"));

        // 同 request_id 重放 409 BILLING_CALL_REPLAYED，不重发上游
        int beforeReplay = upstream.requestCount();
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-emb-1")
                        .header("X-UWork-Request-Id", "req-emb-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"input\":[\"a\",\"b\"],"
                                + "\"encoding_format\":\"float\",\"dimensions\":4}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_CALL_REPLAYED"));
        assertThat(upstream.requestCount()).isEqualTo(beforeReplay);
    }

    @Test
    void 嵌入出口白名单与非法形状拒绝且不触达上游() throws Exception {
        GatewayProvision.precheck(mvc, accessToken, "reply-emb-2", "sess-emb-2", "spc000000031", MODEL);
        int before = upstream.requestCount();
        for (String body : List.of(
                "{\"model\":\"" + MODEL + "\",\"input\":\"x\",\"stream\":true}",
                "{\"model\":\"" + MODEL + "\",\"input\":[]}",
                "{\"model\":\"" + MODEL + "\",\"input\":\"\"}",
                "{\"model\":\"" + MODEL + "\",\"input\":[\"a\",1]}",
                "{\"model\":\"" + MODEL + "\",\"input\":\"x\",\"encoding_format\":\"hex\"}",
                "{\"model\":\"" + MODEL + "\",\"input\":\"x\",\"dimensions\":0}",
                "{\"model\":\"" + MODEL + "\",\"input\":\"x\",\"user\":\"u\"}",
                "{\"input\":\"x\"}")) {
            mvc.perform(post(URL)
                            .header("Authorization", "Bearer " + gatewayToken)
                            .header("X-UWork-Reply-Id", "reply-emb-2")
                            .header("X-UWork-Request-Id", "req-emb-bad")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        }
        mvc.perform(post(URL)
                        .header("X-UWork-Reply-Id", "reply-emb-2")
                        .header("X-UWork-Request-Id", "req-emb-noauth")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"input\":\"x\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_TOKEN_INVALID"));
        assertThat(upstream.requestCount()).isEqualTo(before);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE reply_id = 'reply-emb-2'",
                Integer.class)).isZero();
    }

    @Test
    void 平台价未就绪不触达上游_预检报MODEL_NOT_READY() throws Exception {
        GatewayProvision.precheck(mvc, accessToken, "reply-emb-3", "sess-emb-3", "spc000000031", MODEL);
        int before = upstream.requestCount();
        // 仅 openai 协议渠道承载嵌入：渠道协议改 anthropic 后无协议一致候选
        jdbc.update("UPDATE business_model_channel SET custom_protocol = 'anthropic'");
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-emb-3")
                        .header("X-UWork-Request-Id", "req-emb-proto")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"input\":\"x\"}"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("GATEWAY_CHANNEL_UNAVAILABLE"));
        jdbc.update("UPDATE business_model_channel SET custom_protocol = 'openai'");

        // 适用输入维度 missing → price_incomplete 告警态不可用：预检 MODEL_NOT_READY、网关 404
        publishProviderPrice(MODEL, "missing", "null", "not_applicable", "not_applicable", "not_applicable");
        publishModelPrice(MODEL, "2026-01-02T00:00:00Z");
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-emb-4\",\"session_id\":\"sess-emb-4\","
                                + "\"space_id\":\"spc000000031\",\"model_id\":\"" + MODEL + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"))
                .andExpect(jsonPath("$.model_state").value("price_incomplete"));
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-emb-3")
                        .header("X-UWork-Request-Id", "req-emb-incomplete")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"input\":\"x\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"))
                .andExpect(jsonPath("$.model_state").value("price_incomplete"));
        assertThat(upstream.requestCount()).isEqualTo(before);
    }

    @Test
    void 上游未返回usage按unknown不扣用户不补造token() throws Exception {
        upstream.setJsonBody("{\"object\":\"list\",\"data\":[{\"object\":\"embedding\","
                + "\"embedding\":[0.1],\"index\":0}],\"model\":\"text-embedding-v4\"}");
        GatewayProvision.precheck(mvc, accessToken, "reply-emb-5", "sess-emb-5", "spc000000031", MODEL);
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-emb-5")
                        .header("X-UWork-Request-Id", "req-emb-unknown")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"input\":\"x\"}"))
                .andExpect(status().isOk());
        Map<String, Object> usage = jdbc.queryForMap(
                "SELECT source, `precision`, input_tokens, output_tokens, raw_credits, charged_credits"
                        + " FROM business_usage_record WHERE request_id = 'req-emb-unknown'");
        assertThat(usage.get("source")).isEqualTo("embedding");
        assertThat(usage.get("precision")).isEqualTo("unknown");
        assertThat(usage.get("input_tokens")).isNull();
        assertThat(usage.get("output_tokens")).isNull();
        assertThat(usage.get("raw_credits")).isNull();
        assertThat((BigDecimal) usage.get("charged_credits")).isEqualByComparingTo("0");
        assertThat(jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot WHERE id = 'lot0000emb01'",
                BigDecimal.class)).isEqualByComparingTo("1000");
        assertThat(jdbc.queryForObject(
                "SELECT accrued_credits FROM business_settle_batch WHERE reply_id = 'reply-emb-5'",
                BigDecimal.class)).isEqualByComparingTo("0");
    }

    @Test
    void 未知向量模型须补齐维度规格_运营只能从允许值选择() throws Exception {
        String modelPath = "/api/v1/admin/channels/" + channelId + "/models";
        // 未知模型必须补齐用途/形态与维度规格，未补齐前不可作为默认模型
        mvc.perform(patch(modelPath).param("model_id", NEW_EMBED)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_purpose\":\"embedding\",\"billing_profile\":\"embedding_input\"}"))
                .andExpect(status().isOk());
        publishProviderPrice(NEW_EMBED, "priced", "0.5", "not_applicable", "not_applicable", "not_applicable");
        publishModelPrice(NEW_EMBED, "2026-01-01T00:00:00Z");
        mvc.perform(get("/api/v1/admin/models").header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='" + NEW_EMBED + "')].state")
                        .value("embedding_dimension_incomplete"))
                .andExpect(jsonPath("$[?(@.model_id=='" + NEW_EMBED + "')].effective_dimension",
                        org.hamcrest.Matchers.contains(nullValue())));
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-emb-dim\",\"session_id\":\"sess-emb-dim\","
                                + "\"space_id\":\"spc000000031\",\"model_id\":\"" + NEW_EMBED + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"))
                .andExpect(jsonPath("$.model_state").value("embedding_dimension_incomplete"));
        int before = upstream.requestCount();
        mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-emb-dim")
                        .header("X-UWork-Request-Id", "req-emb-dim")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + NEW_EMBED + "\",\"input\":\"x\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("GATEWAY_MODEL_NOT_FOUND"))
                .andExpect(jsonPath("$.model_state").value("embedding_dimension_incomplete"));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"embedding_model_id\":\"" + NEW_EMBED + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"))
                .andExpect(jsonPath("$.model_state").value("embedding_dimension_incomplete"));
        assertThat(upstream.requestCount()).isEqualTo(before);

        // 非法覆盖校验：空 options、default 不在允许值、有效维度无允许值/不在允许值均拒绝
        for (String payload : List.of(
                "{\"embedding_dimension_options\":[]}",
                "{\"embedding_dimension_options\":[256,512],\"embedding_dimension_default\":1024}",
                "{\"embedding_dimensions\":512}",
                "{\"embedding_dimension_options\":[256,512],\"embedding_dimension_default\":256,"
                        + "\"embedding_dimensions\":1024}")) {
            mvc.perform(patch(modelPath).param("model_id", NEW_EMBED)
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON).content(payload))
                    .andExpect(status().isBadRequest());
        }
        mvc.perform(patch(modelPath).param("model_id", NEW_EMBED)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"embedding_dimension_options\":[256,512,768,1024],"
                                + "\"embedding_dimension_default\":768}"))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/models").header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='" + NEW_EMBED + "')].state").value("ready"))
                .andExpect(jsonPath("$[?(@.model_id=='" + NEW_EMBED + "')].effective_dimension").value(768))
                .andExpect(jsonPath("$[?(@.model_id=='" + NEW_EMBED + "')].descriptor_source").value("operator"));
        mvc.perform(get("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        // 空值回落默认维度
        mvc.perform(patch(modelPath).param("model_id", NEW_EMBED)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"embedding_dimensions\":512}"))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/models").header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='" + NEW_EMBED + "')].embedding_dimensions").value(512));
        mvc.perform(patch(modelPath).param("model_id", NEW_EMBED)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"embedding_dimensions\":null}"))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/models").header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='" + NEW_EMBED + "')].embedding_dimensions").value(768))
                .andExpect(jsonPath("$[?(@.model_id=='" + NEW_EMBED + "')].embedding_dimension_default").value(768));
    }

    private void publishModelPrice(String modelId, String effectiveFrom) throws Exception {
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + modelId + "\",\"coefficient\":2,"
                                + "\"min_charge_credits\":0,\"effective_from\":\"" + effectiveFrom + "\"}"))
                .andExpect(status().isOk());
    }

    private void publishProviderPrice(
            String modelId, String inputState, String inputPrice, String cacheReadState,
            String cacheWriteState, String outputState) throws Exception {
        mvc.perform(post("/api/v1/admin/provider-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + modelId + "\",\"currency\":\"CNY\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"" + inputState + "\","
                                + "\"input_uncached_price\":" + inputPrice + ","
                                + "\"cache_read_state\":\"" + cacheReadState + "\",\"cache_read_price\":null,"
                                + "\"cache_write_state\":\"" + cacheWriteState + "\",\"cache_write_price\":null,"
                                + "\"output_state\":\"" + outputState + "\",\"output_price\":null}"))
                .andExpect(status().isOk());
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
