package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import java.util.Map;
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

/** 覆盖层发布与模型目录视图（US-PLT-06 后端半边；§9.2 合并规则：能力官方卡、商业云端）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class OverlayAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    private String accessToken;
    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "overlay-user@example.com");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "overlay-admin-op@example.com");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
    }

    @Test
    void publishOverlayThenModelsViewMergesOverlayAndEffectivePrice() throws Exception {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000001', 'model-a', 'deepseek', 1, 1,"
                        + " 1.7000, 5.1000, 0.1700, 2.0000, 0.1000, NOW(6))");
        createChannelWithCatalog("[{\"model_id\":\"model-a\",\"upstream_model_id\":\"ds-a\"},"
                + "{\"model_id\":\"model-b\",\"upstream_model_id\":\"ds-b\"}]");

        mvc.perform(put("/api/v1/admin/model-overlays/model-a")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"display_group\":\"旗舰\","
                                + "\"sort_order\":3,\"default_level\":\"high\","
                                + "\"default_window_ratio\":0.75,"
                                + "\"level_map\":{\"off\":{\"enable_thinking\":false},"
                                + "\"high\":{\"thinking_budget\":16384}},"
                                + "\"thinking_ineffective_risk\":false}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.model_id").value("model-a"))
                .andExpect(jsonPath("$.default_level").value("high"));

        MvcResult result = mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode models = JSON.readTree(result.getResponse().getContentAsString());
        assertThat(models.isArray()).isTrue();
        Map<String, JsonNode> byId = new java.util.LinkedHashMap<>();
        models.forEach(node -> byId.put(node.path("model_id").asText(), node));

        // 覆盖层模型：overlay 字段＋生效价格指针
        JsonNode a = byId.get("model-a");
        assertThat(a).isNotNull();
        assertThat(a.path("display_group").asText()).isEqualTo("旗舰");
        assertThat(a.path("sort_order").asInt()).isEqualTo(3);
        assertThat(a.path("default_level").asText()).isEqualTo("high");
        assertThat(a.path("default_window_ratio").asDouble()).isEqualTo(0.75);
        assertThat(a.path("level_map").path("high").path("thinking_budget").asInt()).isEqualTo(16384);
        assertThat(a.path("price").path("rate_version").asInt()).isEqualTo(1);
        assertThat(a.path("price").path("input_credits_per_ktok").asDouble()).isEqualTo(1.7);
        assertThat(a.path("price").path("cache_in_prompt_tokens").asBoolean()).isTrue();

        // 无覆盖层模型（渠道目录承载）：平台默认视图；无价格 → null（禁止填假值）
        JsonNode b = byId.get("model-b");
        assertThat(b).isNotNull();
        assertThat(b.path("default_level").asText()).isEqualTo("medium");
        assertThat(b.path("price").isNull()).isTrue();

        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.overlay.published'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
    }

    @Test
    void invalidOverlayLevelIsRejected() throws Exception {
        mvc.perform(put("/api/v1/admin/model-overlays/model-x")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"default_level\":\"ultra\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void unavailableOverlayIsReflectedInView() throws Exception {
        jdbc.update(
                "INSERT INTO business_model_overlay (model_id, level_map) VALUES ('model-z', '{}')");
        mvc.perform(put("/api/v1/admin/model-overlays/model-z")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":false}"))
                .andExpect(status().isOk());
        MvcResult result = mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode models = JSON.readTree(result.getResponse().getContentAsString());
        JsonNode z = java.util.stream.StreamSupport.stream(models.spliterator(), false)
                .filter(node -> node.path("model_id").asText().equals("model-z"))
                .findFirst()
                .orElse(null);
        assertThat(z).isNotNull();
        assertThat(z.path("is_available").asBoolean()).isFalse();
    }

    private void createChannelWithCatalog(String catalog) throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"primary\",\"provider\":\"deepseek\","
                                + "\"base_url\":\"http://upstream.invalid/v1\",\"api_key\":\"sk-it\","
                                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\"]},"
                                + "\"model_catalog\":"
                                + catalog
                                + "}"))
                .andExpect(status().isOk());
    }
}
