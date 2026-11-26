package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.gateway.ChannelKeyCipher;
import com.uwork.server.gateway.ChannelRepository;
import com.uwork.server.mail.DevLogMailSender;
import com.uwork.server.shared.ShortId;
import java.math.BigDecimal;
import java.time.Instant;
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

/** 模型配置聚合、六态推导与业务默认值维护。 */
@Tag("it")
@SpringBootTest(properties = "pricing.base_model_id=base-model")
@AutoConfigureMockMvc
class ModelAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ChannelRepository channels;
    @Autowired ChannelKeyCipher channelKeyCipher;
    @Autowired DevLogMailSender mailBox;

    private String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_time_band");
        jdbc.update("DELETE FROM business_provider_price");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "model-admin-op@example.com");
    }

    @Test
    void listDerivesPendingMissingPriceAndReadyStatesWithPriceDetails() throws Exception {
        createChannelWithModel("deepseek", "deepseek-chat");
        seedPrice("base-model", 1, "0.21", "0.84", "0", "0", Instant.parse("2026-01-01T00:00:00Z"));

        JsonNode pending = findModel(listModels(), "deepseek-chat");
        assertThat(pending.path("state").asText()).isEqualTo("pending_config");
        assertThat(pending.path("is_available").asBoolean()).isFalse();
        assertThat(pending.path("default_level").asText()).isEqualTo("high");
        assertThat(pending.path("default_window_ratio").asDouble()).isEqualTo(0.5);
        assertThat(pending.path("system_default_level").asText()).isEqualTo("high");
        assertThat(pending.path("system_default_window_ratio").asDouble()).isEqualTo(0.5);

        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"default_window_ratio\":0.7}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.state").value("missing_price"));

        seedPrice("deepseek-chat", 1, "1.7", "5.1", "0.17", "2.0",
                Instant.parse("2026-01-01T00:00:00Z"));
        assertThat(findModel(listModels(), "deepseek-chat").path("state").asText())
                .isEqualTo("missing_price");

        seedProviderPrice("deepseek", "deepseek-chat");
        seedTimeBand();
        seedPrice("deepseek-chat", 2, "2.0", "6.0", "0.2", "2.4",
                Instant.now().plusSeconds(86400));

        JsonNode ready = findModel(listModels(), "deepseek-chat");
        assertThat(ready.path("state").asText()).isEqualTo("ready");
        assertThat(ready.path("label").asText()).isEqualTo("DeepSeek Chat");
        assertThat(ready.path("context_size").asLong()).isEqualTo(1_000_000);
        assertThat(ready.path("rate_version").asInt()).isEqualTo(1);
        assertThat(ready.path("min_charge_credits").asDouble()).isEqualTo(0.1);
        assertThat(ready.path("cache_in_prompt_tokens").asBoolean()).isFalse();
        assertThat(ready.path("system_default_level").asText()).isEqualTo("high");
        assertThat(ready.path("system_default_window_ratio").asDouble()).isEqualTo(0.5);
        assertThat(ready.path("input_credits_per_ktok").asDouble()).isEqualTo(1.7);
        assertThat(ready.path("ratio").asDouble()).isEqualTo(6.9388);
        assertThat(ready.path("time_bands").isArray()).isTrue();
        assertThat(ready.path("upcoming_effective_from").isTextual()).isTrue();
        assertThat(ready.path("provider_costs").isArray()).isTrue();
        assertThat(ready.path("channel_ids").isArray()).isTrue();
        assertThat(ready.path("channel_ids")).hasSize(1);
    }

    @Test
    void defaultsRejectTechnicalFields() throws Exception {
        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"default_window_ratio\":0.7,\"level_map\":{}}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
    }

    @Test
    void defaultsRejectWindowRatioOutsideBoundsAndUnsupportedLevel() throws Exception {
        for (String ratio : new String[] {"0.29", "0.91"}) {
            mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"is_available\":true,\"default_level\":\"high\","
                                    + "\"default_window_ratio\":" + ratio + "}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        }
        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"low\","
                                + "\"default_window_ratio\":0.7}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
    }

    @Test
    void listDerivesMissingMetadataMissingChannelAndDisabledInOrder() throws Exception {
        createChannelWithModel("company-private", "custom-model");
        mvc.perform(put("/api/v1/admin/models/custom-model/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"off\","
                                + "\"default_window_ratio\":0.5}"))
                .andExpect(status().isOk());
        assertThat(findModel(listModels(), "custom-model").path("state").asText())
                .isEqualTo("missing_metadata");

        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"default_window_ratio\":0.5}"))
                .andExpect(status().isOk());
        assertThat(findModel(listModels(), "deepseek-chat").path("state").asText())
                .isEqualTo("missing_channel");

        mvc.perform(put("/api/v1/admin/models/custom-model/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":false,\"default_level\":\"off\","
                                + "\"default_window_ratio\":0.5}"))
                .andExpect(status().isOk());
        assertThat(findModel(listModels(), "custom-model").path("state").asText())
                .isEqualTo("disabled");
    }

    private JsonNode listModels() throws Exception {
        MvcResult result = mvc.perform(get("/api/v1/admin/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private static JsonNode findModel(JsonNode models, String modelId) {
        for (JsonNode model : models) {
            if (modelId.equals(model.path("model_id").asText())) {
                return model;
            }
        }
        throw new AssertionError("模型不存在：" + modelId);
    }

    private void createChannelWithModel(String provider, String modelId) {
        channels.insert(new ChannelRepository.ChannelRow(
                ShortId.next(), "测试渠道", provider, null, null,
                channelKeyCipher.encrypt("sk-it"),
                "[{\"model_id\":\"" + modelId + "\",\"upstream_model_id\":\"" + modelId + "\"}]",
                "active", null, null, null, null, null));
    }

    private void seedPrice(String modelId, int version, String input, String output,
            String cacheRead, String cacheWrite, Instant effectiveFrom) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES (?, ?, 'deepseek', 0, ?, ?, ?, ?, ?, 0.1, ?)",
                ShortId.next(), modelId, version, new BigDecimal(input), new BigDecimal(output),
                new BigDecimal(cacheRead), new BigDecimal(cacheWrite),
                java.sql.Timestamp.from(effectiveFrom));
    }

    private void seedProviderPrice(String provider, String modelId) {
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES (?, ?, ?, 'CNY', 1, 2, 0.1, 1.2,"
                        + " '2026-01-01 00:00:00')",
                ShortId.next(), provider, modelId);
    }

    private void seedTimeBand() {
        jdbc.update(
                "INSERT INTO business_model_time_band (id, model_id, band_start, band_end, weekdays,"
                        + " pricing_mode, multiplier, rate_version, effective_from, status)"
                        + " VALUES (?, 'deepseek-chat', '00:00', '08:00', '[]', 'multiplier',"
                        + " 0.5, 1, '2026-01-01 00:00:00', 'active')",
                ShortId.next());
    }
}
