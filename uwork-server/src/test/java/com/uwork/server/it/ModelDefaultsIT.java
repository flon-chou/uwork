package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.it.support.PriceSeed;
import java.util.List;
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
 * 平台级默认模型配置（ADR-034 / §9.11）：无行＝未配置（version=0、两模型与 updated_at null）、
 * 管理端版本化写入与可空清空（写审计）、客户端登录态只读同形、
 * 未登记字段 400 GATEWAY_PARAM_REJECTED、不在目录或未就绪 409 MODEL_NOT_READY。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ModelDefaultsIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String CHAT_MODEL = "deepseek/chat-model";
    private static final String EMBED_MODEL = "dashscope/embed-model";
    private static final String RERANK_MODEL = "dashscope/rerank-model";
    private static final String UNREADY_MODEL = "deepseek/unready-model";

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
        jdbc.update("DELETE FROM business_model_sync_snapshot");
        PriceSeed.clear(jdbc);
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "defaults-op@example.com");
        operatorId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'defaults-op@example.com'",
                String.class);
        userToken = ItAccounts.registerAndLogin(mvc, mailBox, "defaults-user@example.com");
        GatewayProvision.seedReadinessFixture(jdbc, CHAT_MODEL, List.of("text"));
        GatewayProvision.seedReadinessFixture(jdbc, EMBED_MODEL, List.of("embedding"));
        GatewayProvision.seedReadinessFixture(jdbc, RERANK_MODEL, List.of("rerank"));
        GatewayProvision.seedReadinessFixture(jdbc, UNREADY_MODEL, List.of("text"));
        // 向量模型须维度已补齐才就绪（能力标签 embedding 生效后进入 embedding_dimension_incomplete 判定）
        mvc.perform(patch("/api/v1/admin/channels/chnreadiness/models")
                        .param("model_id", EMBED_MODEL)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"embedding_dimensions\":1024}"))
                .andExpect(status().isOk());
        // 在目录但显式下架（覆盖层 is_available=false）→ default_state=disabled，不可作默认
        jdbc.update("UPDATE business_model_overlay SET is_available = 0 WHERE model_id = ?", UNREADY_MODEL);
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
                .andExpect(jsonPath("$.updated_at").value(nullValue()));
        mvc.perform(get("/api/v1/model-defaults")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(0))
                .andExpect(jsonPath("$.memory_model_id").value(nullValue()))
                .andExpect(jsonPath("$.embedding_model_id").value(nullValue()))
                .andExpect(jsonPath("$.rerank_model_id").value(nullValue()))
                .andExpect(jsonPath("$.updated_at").value(nullValue()));
        mvc.perform(get("/api/v1/model-defaults")).andExpect(status().isUnauthorized());

        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"" + CHAT_MODEL + "\","
                                + "\"embedding_model_id\":\"" + EMBED_MODEL + "\","
                                + "\"rerank_model_id\":\"" + RERANK_MODEL + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.memory_model_id").value(CHAT_MODEL))
                .andExpect(jsonPath("$.embedding_model_id").value(EMBED_MODEL))
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL))
                .andExpect(jsonPath("$.updated_at").isString());

        mvc.perform(get("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.memory_model_id").value(CHAT_MODEL))
                .andExpect(jsonPath("$.embedding_model_id").value(EMBED_MODEL))
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL));
        MvcResult client = mvc.perform(get("/api/v1/model-defaults")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.memory_model_id").value(CHAT_MODEL))
                .andExpect(jsonPath("$.embedding_model_id").value(EMBED_MODEL))
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL))
                .andReturn();
        JsonNode clientBody = JSON.readTree(client.getResponse().getContentAsString());
        assertThat(clientBody.size()).as("客户端只读五字段").isEqualTo(5);

        var row = jdbc.queryForMap(
                "SELECT version, memory_model_id, embedding_model_id, rerank_model_id, updated_by"
                        + " FROM system_model_defaults ORDER BY version DESC LIMIT 1");
        assertThat(((Number) row.get("version")).intValue()).isEqualTo(1);
        assertThat(row.get("rerank_model_id")).isEqualTo(RERANK_MODEL);
        assertThat(row.get("updated_by")).isEqualTo(operatorId);
        JsonNode auditMeta = JSON.readTree(String.valueOf(jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event"
                        + " WHERE action = 'admin.model-defaults.updated' AND subject_id = '1'",
                String.class)));
        assertThat(auditMeta.path("before").path("version").asInt()).isZero();
        assertThat(auditMeta.path("before").path("memory_model_id").isNull()).isTrue();
        assertThat(auditMeta.path("after").path("version").asInt()).isEqualTo(1);
        assertThat(auditMeta.path("after").path("memory_model_id").asText()).isEqualTo(CHAT_MODEL);
        assertThat(auditMeta.path("after").path("embedding_model_id").asText()).isEqualTo(EMBED_MODEL);
        assertThat(auditMeta.path("after").path("rerank_model_id").asText()).isEqualTo(RERANK_MODEL);

        // 可空＝未配置：单字段清空与全清空各自递增版本
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"" + CHAT_MODEL + "\","
                                + "\"embedding_model_id\":null,\"rerank_model_id\":\"" + RERANK_MODEL + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.memory_model_id").value(CHAT_MODEL))
                .andExpect(jsonPath("$.embedding_model_id").value(nullValue()))
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":null,\"embedding_model_id\":null,"
                                + "\"rerank_model_id\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(3))
                .andExpect(jsonPath("$.memory_model_id").value(nullValue()))
                .andExpect(jsonPath("$.embedding_model_id").value(nullValue()))
                .andExpect(jsonPath("$.rerank_model_id").value(nullValue()))
                .andExpect(jsonPath("$.updated_at").isString());
        mvc.perform(get("/api/v1/model-defaults")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(3))
                .andExpect(jsonPath("$.memory_model_id").value(nullValue()))
                .andExpect(jsonPath("$.embedding_model_id").value(nullValue()))
                .andExpect(jsonPath("$.rerank_model_id").value(nullValue()));
    }

    @Test
    void 默认模型类型校验_类型不符409_kind_mismatch() throws Exception {
        for (String[] pair : List.of(
                new String[]{"rerank_model_id", EMBED_MODEL},
                new String[]{"rerank_model_id", CHAT_MODEL},
                new String[]{"embedding_model_id", CHAT_MODEL},
                new String[]{"embedding_model_id", RERANK_MODEL},
                new String[]{"memory_model_id", EMBED_MODEL},
                new String[]{"memory_model_id", RERANK_MODEL})) {
            mvc.perform(put("/api/v1/admin/model-defaults")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"" + pair[0] + "\":\"" + pair[1] + "\"}"))
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"))
                    .andExpect(jsonPath("$.model_state").value("kind_mismatch"));
        }
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_model_defaults", Integer.class)).isZero();

        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"rerank_model_id\":\"" + RERANK_MODEL + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL));
        mvc.perform(get("/api/v1/model-defaults")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rerank_model_id").value(RERANK_MODEL));
    }

    @Test
    void 默认模型不要求上架_未配置覆盖层但运行就绪可选() throws Exception {
        jdbc.update("DELETE FROM business_model_overlay WHERE model_id = ?", CHAT_MODEL);

        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"memory_model_id\":\"" + CHAT_MODEL + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.memory_model_id").value(CHAT_MODEL));

        JsonNode list = JSON.readTree(mvc.perform(get("/api/v1/admin/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString());
        JsonNode view = null;
        for (JsonNode row : list) {
            if (CHAT_MODEL.equals(row.path("model_id").asText())) {
                view = row;
            }
        }
        assertThat(view).isNotNull();
        assertThat(view.path("state").asText()).isEqualTo("pending_config");
        assertThat(view.path("default_state").asText()).isEqualTo("ready");
    }

    @Test
    void 未登记字段与未就绪模型拒绝且不写入() throws Exception {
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
                        .content("{\"memory_model_id\":\"deepseek/not-in-catalog\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"));
        mvc.perform(put("/api/v1/admin/model-defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"embedding_model_id\":\"" + UNREADY_MODEL + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"));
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
}
