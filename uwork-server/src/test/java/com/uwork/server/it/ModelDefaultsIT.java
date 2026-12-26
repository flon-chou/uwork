package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.it.support.PriceSeed;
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

/**
 * 平台级默认模型配置（ADR-034 / §9.11 与 2026-12 纠正版）：
 * 无行＝未配置（version=0、三模型与 updated_at null）、管理端版本化写入与可空清空（写审计）、
 * 客户端登录态只读同形、默认项按描述 purpose/profile 校验、unknown 与未就绪 409 MODEL_NOT_READY。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ModelDefaultsIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String CHAT_MODEL = "dashscope/qwen4-max";
    private static final String EMBED_MODEL = "dashscope/text-embedding-v4";
    private static final String RERANK_MODEL = "dashscope/qwen3-rerank";
    private static final String DECISION_MODEL = "dashscope/decision-model";
    private static final String UNREADY_MODEL = "dashscope/kimi-k3.1-pro";
    private static final String UNKNOWN_MODEL = "dashscope/qwen-new-unknown";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String operatorToken;
    private String operatorId;
    private String userToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_model_defaults");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        PriceSeed.clear(jdbc);
        jdbc.update("DELETE FROM business_model_sync_snapshot");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "defaults-op@example.com");
        operatorId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'defaults-op@example.com'",
                String.class);
        userToken = ItAccounts.registerAndLogin(mvc, mailBox, "defaults-user@example.com");
        seedModelCatalog();
        seedPrice(CHAT_MODEL, "chat_token", "1");
        seedPrice(EMBED_MODEL, "embedding_input", "0.5");
        seedPrice(RERANK_MODEL, "rerank_input", "0.6");
        seedPrice(DECISION_MODEL, "decision_input", "0.6");
        seedPrice(UNREADY_MODEL, "chat_token", "1");
        seedPrice(UNKNOWN_MODEL, "chat_token", "1"); // 即使有价格，unknown 仍 fail-closed
        // 在目录但显式下架（覆盖层 is_available=false）→ default_state=disabled，不可作默认
        jdbc.update("INSERT INTO business_model_overlay (model_id, is_available) VALUES (?,0)", UNREADY_MODEL);
    }

    private void seedModelCatalog() {
        String catalog = "["
                + entry(CHAT_MODEL, "qwen4-max") + ","
                + entry(EMBED_MODEL, "text-embedding-v4") + ","
                + entry(RERANK_MODEL, "qwen3-rerank") + ","
                + entry(DECISION_MODEL, "decision-model") + ","
                + entry(UNREADY_MODEL, "kimi-k3.1-pro") + ","
                + entry(UNKNOWN_MODEL, "qwen-new-unknown")
                + "]";
        jdbc.update("INSERT INTO business_model_channel (id,name,provider,api_key_cipher,model_catalog,status)"
                + " VALUES ('chdefaults','默认模型夹具','dashscope',X'01',?,'active')", catalog);
    }

    private static String entry(String modelId, String upstreamId) {
        return "{\"model_id\":\"" + modelId + "\",\"upstream_model_id\":\"" + upstreamId + "\"}";
    }

    private void seedPrice(String modelId, String profile, String inputPrice) {
        boolean inputOnly = !"chat_token".equals(profile);
        String state = inputOnly ? "not_applicable" : "priced";
        java.math.BigDecimal input = new java.math.BigDecimal(inputPrice);
        java.math.BigDecimal other = inputOnly ? null : new java.math.BigDecimal("1");
        jdbc.update("INSERT INTO business_provider_price_version (id,model_id,rate_version,currency,price_unit,"
                        + "billing_profile,input_uncached_state,input_uncached_price,cache_read_state,"
                        + "cache_read_price,cache_write_state,cache_write_price,output_state,output_price,"
                        + "thinking_output_price) VALUES (?,?,1,'CNY','每百万tokens',?,'priced',?,?,?,?,?,?,?,NULL)",
                com.uwork.server.common.ShortId.next(), modelId, profile, input,
                state, other, state, other, state, other);
        jdbc.update("INSERT INTO business_model_price_version (id,model_id,rate_version,billing_profile,"
                        + "coefficient,exchange_ratio,input_uncached_credits_per_mtok,"
                        + "cache_read_credits_per_mtok,cache_write_credits_per_mtok,output_credits_per_mtok,"
                        + "thinking_output_credits_per_mtok,min_charge_credits,effective_from) "
                        + "VALUES (?,?,1,?,2,100,?,?,?,?,NULL,0,'2020-01-01 00:00:00.000000')",
                com.uwork.server.common.ShortId.next(), modelId, profile,
                input.multiply(new java.math.BigDecimal("200")),
                inputOnly ? null : new java.math.BigDecimal("200"),
                inputOnly ? null : new java.math.BigDecimal("200"),
                inputOnly ? null : new java.math.BigDecimal("400"));
    }

    @Test
    void 默认配置无行未配置_管理端版本化维护_客户端只读同形_可空清空() throws Exception {
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_model_defaults", Integer.class)).isZero();

        mvc.perform(get("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(0))
                .andExpect(jsonPath("$.memory_model_id").value(nullValue()))
                .andExpect(jsonPath("$.embedding_model_id").value(nullValue()))
                .andExpect(jsonPath("$.rerank_model_id").value(nullValue()))
                .andExpect(jsonPath("$.decision_model_id").value(nullValue()))
                .andExpect(jsonPath("$.decision_model.available").value(false))
                .andExpect(jsonPath("$.updated_at").value(nullValue()));
        mvc.perform(get("/api/v1/model-defaults")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(0))
                .andExpect(jsonPath("$.memory_model_id").value(nullValue()))
                .andExpect(jsonPath("$.embedding_model_id").value(nullValue()))
                .andExpect(jsonPath("$.rerank_model_id").value(nullValue()))
                .andExpect(jsonPath("$.decision_model_id").value(nullValue()))
                .andExpect(jsonPath("$.decision_model.available").value(false))
                .andExpect(jsonPath("$.updated_at").value(nullValue()));
        mvc.perform(get("/api/v1/model-defaults")).andExpect(status().isUnauthorized());

        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"" + CHAT_MODEL + "\","
                                + "\"embedding_model_id\":\"" + EMBED_MODEL + "\","
                                + "\"rerank_model_id\":\"" + RERANK_MODEL + "\","
                                + "\"decision_model_id\":\"" + DECISION_MODEL + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.memory_model_id").value(CHAT_MODEL))
                .andExpect(jsonPath("$.embedding_model_id").value(EMBED_MODEL))
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL))
                .andExpect(jsonPath("$.decision_model_id").value(DECISION_MODEL))
                .andExpect(jsonPath("$.decision_model.model_id").value(DECISION_MODEL))
                .andExpect(jsonPath("$.decision_model.source").value("platform"))
                .andExpect(jsonPath("$.decision_model.available").value(true))
                .andExpect(jsonPath("$.decision_model.reason").value(nullValue()))
                .andExpect(jsonPath("$.updated_at").isString());

        mvc.perform(get("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.memory_model_id").value(CHAT_MODEL))
                .andExpect(jsonPath("$.embedding_model_id").value(EMBED_MODEL))
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL))
                .andExpect(jsonPath("$.decision_model_id").value(DECISION_MODEL));
        MvcResult client = mvc.perform(get("/api/v1/model-defaults")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.memory_model_id").value(CHAT_MODEL))
                .andExpect(jsonPath("$.embedding_model_id").value(EMBED_MODEL))
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL))
                .andExpect(jsonPath("$.decision_model_id").value(DECISION_MODEL))
                .andExpect(jsonPath("$.decision_model.available").value(true))
                .andReturn();
        JsonNode clientBody = JSON.readTree(client.getResponse().getContentAsString());
        assertThat(clientBody.size()).as("客户端只读字段与只读决策状态").isEqualTo(7);

        var row = jdbc.queryForMap(
                "SELECT version, memory_model_id, embedding_model_id, rerank_model_id,"
                        + " decision_model_id, updated_by"
                        + " FROM system_model_defaults ORDER BY version DESC LIMIT 1");
        assertThat(((Number) row.get("version")).intValue()).isEqualTo(1);
        assertThat(row.get("updated_by")).isEqualTo(operatorId);
        assertThat(row.get("rerank_model_id")).isEqualTo(RERANK_MODEL);
        assertThat(row.get("decision_model_id")).isEqualTo(DECISION_MODEL);
        JsonNode auditMeta = JSON.readTree(String.valueOf(jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event"
                        + " WHERE action = 'admin.model-defaults.updated' AND subject_id = '1'",
                String.class)));
        assertThat(auditMeta.path("before").path("version").asInt()).isZero();
        assertThat(auditMeta.path("after").path("version").asInt()).isEqualTo(1);
        assertThat(auditMeta.path("after").path("rerank_model_id").asText()).isEqualTo(RERANK_MODEL);
        assertThat(auditMeta.path("after").path("decision_model_id").asText()).isEqualTo(DECISION_MODEL);

        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"" + CHAT_MODEL + "\","
                                + "\"embedding_model_id\":null,\"rerank_model_id\":null,"
                                + "\"decision_model_id\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.memory_model_id").value(CHAT_MODEL))
                .andExpect(jsonPath("$.embedding_model_id").value(nullValue()))
                .andExpect(jsonPath("$.rerank_model_id").value(nullValue()))
                .andExpect(jsonPath("$.decision_model_id").value(nullValue()));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":null,\"embedding_model_id\":null,"
                                + "\"rerank_model_id\":null,\"decision_model_id\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(3))
                .andExpect(jsonPath("$.memory_model_id").value(nullValue()))
                .andExpect(jsonPath("$.embedding_model_id").value(nullValue()))
                .andExpect(jsonPath("$.rerank_model_id").value(nullValue()))
                .andExpect(jsonPath("$.decision_model_id").value(nullValue()));
    }

    @Test
    void 默认模型不要求上架_目录与维度按模型描述下发() throws Exception {
        jdbc.update("DELETE FROM business_model_overlay WHERE model_id = ?", CHAT_MODEL);

        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"" + CHAT_MODEL + "\","
                                + "\"embedding_model_id\":\"" + EMBED_MODEL + "\","
                                + "\"rerank_model_id\":\"" + RERANK_MODEL + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1));

        JsonNode list = JSON.readTree(mvc.perform(get("/api/v1/admin/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString());
        JsonNode chat = rowOf(list, CHAT_MODEL);
        assertThat(chat.path("state").asText()).isEqualTo("pending_config");
        assertThat(chat.path("default_state").asText()).isEqualTo("ready");
        assertThat(chat.path("model_purpose").asText()).isEqualTo("chat");
        assertThat(chat.path("billing_profile").asText()).isEqualTo("chat_token");
        JsonNode embed = rowOf(list, EMBED_MODEL);
        assertThat(embed.path("state").asText()).isEqualTo("ready");
        assertThat(embed.path("default_state").asText()).isEqualTo("ready");
        assertThat(embed.path("model_purpose").asText()).isEqualTo("embedding");
        assertThat(embed.path("billing_profile").asText()).isEqualTo("embedding_input");
        assertThat(embed.path("dimension_default").asInt()).isEqualTo(1024);
        assertThat(embed.path("effective_dimension").asInt()).isEqualTo(1024);
        assertThat(embed.path("dimension_options").toString()).contains("512", "1024");
        assertThat(embed.path("provider_price").path("cache_read_state").asText()).isEqualTo("not_applicable");
        JsonNode rerank = rowOf(list, RERANK_MODEL);
        assertThat(rerank.path("state").asText()).isEqualTo("ready");
        assertThat(rerank.path("model_purpose").asText()).isEqualTo("rerank");
        assertThat(rerank.path("billing_profile").asText()).isEqualTo("rerank_input");
        assertThat(rerank.path("effective_dimension").isNull()).isTrue();

        JsonNode catalog = JSON.readTree(mvc.perform(get("/api/v1/models")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString());
        JsonNode embedRow = rowOf(catalog, EMBED_MODEL);
        assertThat(embedRow.path("model_purpose").asText()).isEqualTo("embedding");
        assertThat(embedRow.path("billing_profile").asText()).isEqualTo("embedding_input");
        assertThat(embedRow.path("embedding_dimension_options").toString()).contains("512", "1024");
        assertThat(embedRow.path("embedding_dimension_default").asInt()).isEqualTo(1024);
        assertThat(embedRow.path("embedding_dimensions").asInt()).isEqualTo(1024);
        assertThat(embedRow.path("capabilities").toString()).contains("embedding");
        JsonNode rerankRow = rowOf(catalog, RERANK_MODEL);
        assertThat(rerankRow.path("model_purpose").asText()).isEqualTo("rerank");
        assertThat(rerankRow.path("embedding_dimensions").isNull()).isTrue();
    }

    @Test
    void 未登记字段_类型不匹配_unknown与未就绪模型拒绝且不写入() throws Exception {
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"" + CHAT_MODEL + "\",\"unknown\":1}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":123}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision_model_id\":123}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"dashscope/not-in-catalog\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"));
        // 显式下架不可作默认
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"" + UNREADY_MODEL + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"));
        // 三类默认项的 purpose/profile 校验：互不匹配与 unknown 均拒绝
        for (String body : java.util.List.of(
                "{\"memory_model_id\":\"" + EMBED_MODEL + "\"}",
                "{\"memory_model_id\":\"" + RERANK_MODEL + "\"}",
                "{\"memory_model_id\":\"" + UNKNOWN_MODEL + "\"}",
                "{\"embedding_model_id\":\"" + CHAT_MODEL + "\"}",
                "{\"embedding_model_id\":\"" + RERANK_MODEL + "\"}",
                "{\"rerank_model_id\":\"" + CHAT_MODEL + "\"}",
                "{\"rerank_model_id\":\"" + EMBED_MODEL + "\"}",
                "{\"decision_model_id\":\"" + CHAT_MODEL + "\"}",
                "{\"decision_model_id\":\"" + EMBED_MODEL + "\"}",
                "{\"decision_model_id\":\"" + RERANK_MODEL + "\"}",
                "{\"decision_model_id\":\"" + UNKNOWN_MODEL + "\"}")) {
            mvc.perform(put("/api/v1/admin/model-defaults")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"));
        }
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_model_defaults", Integer.class)).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.model-defaults.updated'",
                Integer.class)).isZero();
        // 非运营禁止访问管理端读写
        mvc.perform(get("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(userToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"" + CHAT_MODEL + "\"}"))
                .andExpect(status().isForbidden());
    }

    private static JsonNode rowOf(JsonNode rows, String modelId) {
        for (JsonNode row : rows) {
            if (modelId.equals(row.path("model_id").asText())) return row;
        }
        throw new AssertionError("模型行缺失：" + modelId);
    }
}
