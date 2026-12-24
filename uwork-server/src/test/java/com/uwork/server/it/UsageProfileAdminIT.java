package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.PriceSeed;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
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
 * 平台用量画像（US-PLT-21 / §5.7.1）：GET 种子画像与公开接口仅下发 reference_multiplier；
 * PUT 版本化、校验（400 GATEWAY_PARAM_REJECTED）、expected_version 冲突（409）、审计，
 * 且不重发平台价版本、不改套餐配置版本；画像缺失时公开接口保持 200 且倍率为 null、管理端报错。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class UsageProfileAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;
    String operatorId;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_plan");
        PriceSeed.clear(jdbc);
        restoreSeedProfile();
        operatorToken = ItAccounts.registerOperator(
                mvc, mailBox, jdbc, "usage-profile-op@example.com");
        operatorId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'usage-profile-op@example.com'",
                String.class);
    }

    @AfterEach
    void restoreProfile() {
        restoreSeedProfile();
    }

    @Test
    void getReturnsSeedProfileAndPublicPricingCarriesReferenceMultiplierOnly() throws Exception {
        seedModel("deepseek/model-a", "5", "20");

        MvcResult profileResult = mvc.perform(get("/api/v1/admin/usage-profile")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.updated_by").value("system-seed"))
                .andExpect(jsonPath("$.updated_at").isNotEmpty())
                .andReturn();
        JsonNode profile = JSON.readTree(profileResult.getResponse().getContentAsString());
        assertThat(profile.path("input_weight").decimalValue()).isEqualByComparingTo("0.6");
        assertThat(profile.path("output_weight").decimalValue()).isEqualByComparingTo("0.4");
        assertThat(profile.path("cache_read_weight").decimalValue()).isEqualByComparingTo("0");
        assertThat(profile.path("cache_write_weight").decimalValue()).isEqualByComparingTo("0");

        MvcResult pricingResult = mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode body = JSON.readTree(pricingResult.getResponse().getContentAsString());
        JsonNode model = body.path("models").get(0);
        // 0.6×500 + 0.4×2000 = 1100；1100 ÷ 800 = 1.375
        assertThat(model.path("input_uncached_credits_per_mtok").decimalValue())
                .isEqualByComparingTo("500");
        assertThat(model.path("output_credits_per_mtok").decimalValue())
                .isEqualByComparingTo("2000");
        assertThat(model.path("reference_multiplier").decimalValue())
                .isEqualByComparingTo("1.375");
        for (String forbidden : new String[] {
                "usage_profile", "input_weight", "anchor", "provider_price", "coefficient", "exchange_ratio"}) {
            assertThat(model.has(forbidden)).as("公开面不含 %s", forbidden).isFalse();
        }
        assertThat(body.has("usage_profile")).isFalse();
        assertThat(body.has("anchor")).isFalse();
    }

    @Test
    void putUpdatesVersionWithoutRepricingModelsOrPlans() throws Exception {
        seedModel("deepseek/model-a", "5", "20");
        insertPlan("plndv0000001", "personal", "29.90", "1000", "derived", 1);
        insertPlan("plnmn0000001", "personal", "29.90", "3000", "manual", 1);
        List<Map<String, Object>> priceRowsBefore = jdbc.queryForList(
                "SELECT * FROM business_model_price_version ORDER BY id");
        List<Map<String, Object>> providerRowsBefore = jdbc.queryForList(
                "SELECT * FROM business_provider_price_version ORDER BY id");
        List<Map<String, Object>> planRowsBefore = jdbc.queryForList(
                "SELECT * FROM business_plan ORDER BY id");

        mvc.perform(put("/api/v1/admin/usage-profile")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"input_weight\":0.5,\"output_weight\":0.5,"
                                + "\"cache_read_weight\":0,\"cache_write_weight\":0,"
                                + "\"expected_version\":1}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.updated_by").value(operatorId))
                .andExpect(jsonPath("$.updated_at").isNotEmpty());

        JsonNode pricing = JSON.readTree(mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        // 0.5×500 + 0.5×2000 = 1250；1250 ÷ 800 = 1.5625
        assertThat(pricing.path("models").get(0).path("reference_multiplier").decimalValue())
                .isEqualByComparingTo("1.5625");

        // 画像变更不重发平台价版本、不改原价版本、不重算套餐积分/配置版本
        assertThat(jdbc.queryForList(
                "SELECT * FROM business_model_price_version ORDER BY id")).isEqualTo(priceRowsBefore);
        assertThat(jdbc.queryForList(
                "SELECT * FROM business_provider_price_version ORDER BY id")).isEqualTo(providerRowsBefore);
        assertThat(jdbc.queryForList("SELECT * FROM business_plan ORDER BY id")).isEqualTo(planRowsBefore);
        assertThat(jdbc.queryForObject(
                "SELECT config_version FROM business_plan WHERE id = 'plndv0000001'",
                Integer.class)).isEqualTo(1);

        MvcResult reread = mvc.perform(get("/api/v1/admin/usage-profile")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.updated_by").value(operatorId))
                .andReturn();
        JsonNode profile = JSON.readTree(reread.getResponse().getContentAsString());
        assertThat(profile.path("input_weight").decimalValue()).isEqualByComparingTo("0.5");
        assertThat(profile.path("output_weight").decimalValue()).isEqualByComparingTo("0.5");
        assertThat(profile.path("cache_read_weight").decimalValue()).isEqualByComparingTo("0");
        assertThat(profile.path("cache_write_weight").decimalValue()).isEqualByComparingTo("0");

        Map<String, Object> audit = jdbc.queryForMap(
                "SELECT actor_type, actor_id, subject_type, subject_id, metadata"
                        + " FROM system_audit_event WHERE action = 'admin.usage-profile.updated'");
        assertThat(audit.get("actor_type")).isEqualTo("operator");
        assertThat(audit.get("actor_id")).isEqualTo(operatorId);
        assertThat(audit.get("subject_type")).isEqualTo("usage_profile");
        assertThat(audit.get("subject_id")).isEqualTo("2");
        JsonNode metadata = JSON.readTree(String.valueOf(audit.get("metadata")));
        assertThat(metadata.path("before").path("input_weight").decimalValue())
                .isEqualByComparingTo("0.6");
        assertThat(metadata.path("before").path("output_weight").decimalValue())
                .isEqualByComparingTo("0.4");
        assertThat(metadata.path("before").path("version").asInt()).isEqualTo(1);
        assertThat(metadata.path("after").path("input_weight").decimalValue())
                .isEqualByComparingTo("0.5");
        assertThat(metadata.path("after").path("output_weight").decimalValue())
                .isEqualByComparingTo("0.5");
        assertThat(metadata.path("after").path("cache_read_weight").decimalValue())
                .isEqualByComparingTo("0");
        assertThat(metadata.path("after").path("cache_write_weight").decimalValue())
                .isEqualByComparingTo("0");
        assertThat(metadata.path("after").path("version").asInt()).isEqualTo(2);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "{\"input_weight\":0.5,\"output_weight\":0.6,\"cache_read_weight\":0,\"cache_write_weight\":0}",
        "{\"input_weight\":-0.1,\"output_weight\":1.1,\"cache_read_weight\":0,\"cache_write_weight\":0}",
        "{\"input_weight\":0.6,\"output_weight\":0.4,\"cache_read_weight\":0}",
        "{\"input_weight\":0.3333333,\"output_weight\":0.6666667,\"cache_read_weight\":0,\"cache_write_weight\":0}",
        "{\"input_weight\":\"abc\",\"output_weight\":0.4,\"cache_read_weight\":0,\"cache_write_weight\":0.6}",
        "{\"input_weight\":null,\"output_weight\":0.4,\"cache_read_weight\":0.6,\"cache_write_weight\":0}",
        "{}",
    })
    void putRejectsInvalidWeightsWithGatewayParamRejected(String body) throws Exception {
        mvc.perform(put("/api/v1/admin/usage-profile")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                .andExpect(jsonPath("$.detail").value("画像权重最多 6 位小数且非负、和为 1"));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_usage_profile", Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.usage-profile.updated'",
                Integer.class)).isZero();
    }

    @Test
    void putAcceptsNumericStrings() throws Exception {
        mvc.perform(put("/api/v1/admin/usage-profile")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"input_weight\":\"0.5\",\"output_weight\":\"0.5\","
                                + "\"cache_read_weight\":\"0\",\"cache_write_weight\":\"0\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2));
    }

    @Test
    void putAcceptsSixDecimalWeights() throws Exception {
        MvcResult result = mvc.perform(put("/api/v1/admin/usage-profile")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"input_weight\":0.333333,\"output_weight\":0.666667,"
                                + "\"cache_read_weight\":0,\"cache_write_weight\":0}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andReturn();
        JsonNode profile = JSON.readTree(result.getResponse().getContentAsString());
        assertThat(profile.path("input_weight").decimalValue()).isEqualByComparingTo("0.333333");
        assertThat(profile.path("output_weight").decimalValue()).isEqualByComparingTo("0.666667");
        assertThat(profile.path("cache_read_weight").decimalValue()).isEqualByComparingTo("0");
        assertThat(profile.path("cache_write_weight").decimalValue()).isEqualByComparingTo("0");
    }

    @Test
    void staleExpectedVersionReturns409AndDoesNotWrite() throws Exception {
        mvc.perform(put("/api/v1/admin/usage-profile")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"input_weight\":0.5,\"output_weight\":0.5,"
                                + "\"cache_read_weight\":0,\"cache_write_weight\":0,"
                                + "\"expected_version\":1}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2));

        mvc.perform(put("/api/v1/admin/usage-profile")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"input_weight\":0.3,\"output_weight\":0.7,"
                                + "\"cache_read_weight\":0,\"cache_write_weight\":0,"
                                + "\"expected_version\":1}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.detail")
                        .value("用量画像版本冲突（他人已更新，请刷新后重试）"));
        assertThat(jdbc.queryForObject(
                "SELECT MAX(version) FROM system_usage_profile", Integer.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.usage-profile.updated'",
                Integer.class)).isEqualTo(1);
    }

    @Test
    void missingProfileYieldsNullMultipliersOnPublicPricingButAdminGetFails() throws Exception {
        seedModel("deepseek/model-a", "5", "20");
        seedModel("deepseek/model-b", "10", "40");
        jdbc.update("DELETE FROM system_usage_profile");
        try {
            MvcResult result = mvc.perform(get("/api/v1/pricing"))
                    .andExpect(status().isOk())
                    .andReturn();
            JsonNode models = JSON.readTree(result.getResponse().getContentAsString())
                    .path("models");
            assertThat(models.size()).isEqualTo(2);
            for (JsonNode model : models) {
                assertThat(model.has("reference_multiplier")).isTrue();
                assertThat(model.path("reference_multiplier").isNull()).isTrue();
            }

            mvc.perform(get("/api/v1/admin/usage-profile")
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andExpect(status().isInternalServerError());
        } finally {
            restoreSeedProfile();
        }
    }

    private void restoreSeedProfile() {
        jdbc.update("DELETE FROM system_usage_profile");
        jdbc.update("INSERT INTO system_usage_profile (version, input_weight, output_weight,"
                + " cache_read_weight, cache_write_weight, updated_by)"
                + " VALUES (1, 0.600000, 0.400000, 0.000000, 0.000000, 'system-seed')");
    }

    /** 原价 输入/输出（CNY 每百万 tokens）与平台价（比例 100、系数 1：原价 × 100）显式播种，缓存二维为 0。 */
    private void seedModel(String modelId, String input, String output) {
        PriceSeed.seedChatDescriptor(jdbc, modelId);
        PriceSeed.seedProviderAllPriced(jdbc, modelId, 1, "CNY", "每百万tokens",
                input, output, "0", "0", null);
        PriceSeed.seedModelVersion(jdbc, modelId, 1, "1", "100",
                new BigDecimal(input).multiply(BigDecimal.valueOf(100)).toPlainString(),
                "0", "0",
                new BigDecimal(output).multiply(BigDecimal.valueOf(100)).toPlainString(),
                null, "0", Instant.parse("2026-01-01T00:00:00Z"), null);
    }

    private void insertPlan(String id, String audience, String price, String credits,
            String creditsSource, int configVersion) {
        jdbc.update(
                "INSERT INTO business_plan (id, code, name, audience, status, price, currency,"
                        + " billing_cycle, credits_included, credits_source, bonus_credits,"
                        + " validity_days, seat_count, config_version)"
                        + " VALUES (?, ?, ?, ?, 'disabled', ?, 'CNY', ?, ?, ?, 0, 30, NULL, ?)",
                id, "it-" + id, "IT套餐-" + id, audience, new BigDecimal(price),
                "trial".equals(audience) ? "one_time" : "monthly",
                new BigDecimal(credits), creditsSource, configVersion);
    }
}
