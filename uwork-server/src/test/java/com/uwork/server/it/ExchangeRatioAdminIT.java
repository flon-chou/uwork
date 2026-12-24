package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.PriceSeed;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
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
 * 平台积分兑换比例（US-PLT-20）：GET 未设置态与影响面、PUT 校验、版本化与平台级重估
 * （模型重发/待生效跳过、派生态套餐重算与手工优惠保留、审计、失败整体回滚）、
 * 模型平台价发布请求携带 exchange_ratio 拒绝与未设置 409。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ExchangeRatioAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;
    String operatorId;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM system_exchange_ratio");
        ItPlans.clear(jdbc);
        PriceSeed.clear(jdbc);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "exchange-op@example.com");
        operatorId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'exchange-op@example.com'",
                String.class);
    }

    @Test
    void getWhenUnsetReturnsNullRatioAndAffectedCounts() throws Exception {
        Instant now = Instant.now();
        seedPairedModel("deepseek/a", 1, "2", "500", "0.3", now.minusSeconds(3600), null);
        PriceSeed.seedChatDescriptor(jdbc, "deepseek/b");
        PriceSeed.seedProviderAllPriced(jdbc, "deepseek/b", 1, "CNY", "每百万tokens",
                "1", "2", "0.1", "0.2", null);
        PriceSeed.seedModelVersion(jdbc, "deepseek/b", 1, "1", "1000", "1", "0.1", "0.2", "2",
                null, "0", now.minusSeconds(3600), null);
        PriceSeed.seedModelVersion(jdbc, "deepseek/b", 2, "1", "1000", "1", "0.1", "0.2", "2",
                null, "0", now.plusSeconds(86400), null);
        insertPlan("plndv0000001", "personal", "29.90", "1000", "derived", 1);
        insertPlan("plnmn0000001", "personal", "29.90", "3000", "manual", 1);
        insertPlan("plntr0000001", "trial", "0", "1000", "manual", 1);

        mvc.perform(get("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ratio").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.version").value(0))
                .andExpect(jsonPath("$.updated_by").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.updated_at").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.affected.models_to_republish").value(1))
                .andExpect(jsonPath("$.affected.models_pending_future").value(1))
                .andExpect(jsonPath("$.affected.derived_plans").value(1))
                .andExpect(jsonPath("$.affected.manual_plans").value(1));
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "{}",
        "{\"ratio\":0}",
        "{\"ratio\":-1}",
        "{\"ratio\":0.123456789}",
        "{\"ratio\":10000000000}",
        "{\"ratio\":\"1000\"}",
        "{\"ratio\":null}",
    })
    void putRejectsInvalidRatioWithoutWriting(String body) throws Exception {
        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_exchange_ratio", Integer.class)).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.exchange-ratio.updated'",
                Integer.class)).isZero();
    }

    @Test
    void putWritesVersionedRowRepricesModelsRederivesDerivedPlansAndAudits() throws Exception {
        Instant now = Instant.now();
        // 模型 A：既有平台价版本（系数 2、最低计费 0.3，旧冻结比例 500），无待生效版本 → 重发
        seedPairedModel("deepseek/a", 1, "2", "500", "0.3", now.minusSeconds(3600), null);
        // 模型 B：存在更晚待生效平台价版本 → 跳过并报告，不覆盖
        PriceSeed.seedChatDescriptor(jdbc, "deepseek/b");
        PriceSeed.seedProviderAllPriced(jdbc, "deepseek/b", 1, "CNY", "每百万tokens",
                "1", "2", "0.1", "0.2", null);
        PriceSeed.seedModelVersion(jdbc, "deepseek/b", 1, "1", "1000", "1", "0.1", "0.2", "2",
                null, "0", now.minusSeconds(3600), null);
        PriceSeed.seedModelVersion(jdbc, "deepseek/b", 2, "3", "1000", "1", "0.1", "0.2", "2",
                null, "0", now.plusSeconds(86400), null);
        // 派生态与手工优惠套餐；体验套餐恒 manual 不参与
        insertPlan("plndv0000001", "personal", "29.90", "1000", "derived", 1);
        insertPlan("plnmn0000001", "personal", "29.90", "3000", "manual", 1);
        insertPlan("plntr0000001", "trial", "0", "1000", "manual", 1);

        MvcResult result = mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":800}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ratio").value(800.0))
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.updated_by").value(operatorId))
                .andExpect(jsonPath("$.updated_at").isNotEmpty())
                .andExpect(jsonPath("$.models_republished[0]").value("deepseek/a"))
                .andExpect(jsonPath("$.models_republished.length()").value(1))
                .andExpect(jsonPath("$.models_skipped.length()").value(1))
                .andExpect(jsonPath("$.models_skipped[0].model_id").value("deepseek/b"))
                .andExpect(jsonPath("$.models_skipped[0].reason").value("pending_future_version"))
                .andExpect(jsonPath("$.plans_rederived").value(1))
                .andExpect(jsonPath("$.plans_manual_kept").value(1))
                .andReturn();
        JsonNode body = JSON.readTree(result.getResponse().getContentAsString());
        assertThat(body.path("ratio").decimalValue()).isEqualByComparingTo("800");

        // 模型 A：按既有系数/最低计费与当前供应商原价版本 × 新比例发布新平台价版本，旧版本封口
        Map<String, Object> latestA = jdbc.queryForMap(
                "SELECT rate_version, coefficient, exchange_ratio, min_charge_credits,"
                        + " input_uncached_credits_per_mtok, cache_read_credits_per_mtok,"
                        + " cache_write_credits_per_mtok, output_credits_per_mtok, effective_from, effective_to"
                        + " FROM business_model_price_version WHERE model_id = 'deepseek/a'"
                        + " ORDER BY rate_version DESC LIMIT 1");
        assertThat(latestA.get("rate_version")).isEqualTo(2);
        assertThat((BigDecimal) latestA.get("coefficient")).isEqualByComparingTo("2");
        assertThat((BigDecimal) latestA.get("exchange_ratio")).isEqualByComparingTo("800");
        assertThat((BigDecimal) latestA.get("min_charge_credits")).isEqualByComparingTo("0.3");
        // 1.7 / 0.17 / 2.0 / 5.1 × 800 × 2（积分/百万 token）
        assertThat((BigDecimal) latestA.get("input_uncached_credits_per_mtok")).isEqualByComparingTo("2720");
        assertThat((BigDecimal) latestA.get("cache_read_credits_per_mtok")).isEqualByComparingTo("272");
        assertThat((BigDecimal) latestA.get("cache_write_credits_per_mtok")).isEqualByComparingTo("3200");
        assertThat((BigDecimal) latestA.get("output_credits_per_mtok")).isEqualByComparingTo("8160");
        assertThat(jdbc.queryForObject(
                "SELECT effective_to FROM business_model_price_version"
                        + " WHERE model_id = 'deepseek/a' AND rate_version = 1",
                java.sql.Timestamp.class)).isNotNull();
        // 新平台价版本沿用新共享版本号并复制原价版本
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_provider_price_version WHERE model_id = 'deepseek/a'"
                        + " AND rate_version = 2", Integer.class)).isEqualTo(1);

        // 模型 B：待生效版本不动、不新增版本
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_price_version WHERE model_id = 'deepseek/b'",
                Integer.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject(
                "SELECT coefficient FROM business_model_price_version"
                        + " WHERE model_id = 'deepseek/b' AND rate_version = 2", BigDecimal.class))
                .isEqualByComparingTo("3");

        // 派生态套餐重算并递增 config_version；manual 与体验套餐保持不变
        Map<String, Object> derived = jdbc.queryForMap(
                "SELECT credits_included, credits_source, config_version FROM business_plan"
                        + " WHERE id = 'plndv0000001'");
        assertThat((BigDecimal) derived.get("credits_included")).isEqualByComparingTo("23920.0000");
        assertThat(derived.get("credits_source")).isEqualTo("derived");
        assertThat(derived.get("config_version")).isEqualTo(2);
        Map<String, Object> manual = jdbc.queryForMap(
                "SELECT credits_included, credits_source, config_version FROM business_plan"
                        + " WHERE id = 'plnmn0000001'");
        assertThat((BigDecimal) manual.get("credits_included")).isEqualByComparingTo("3000");
        assertThat(manual.get("credits_source")).isEqualTo("manual");
        assertThat(manual.get("config_version")).isEqualTo(1);
        Map<String, Object> trial = jdbc.queryForMap(
                "SELECT credits_included, credits_source, config_version FROM business_plan"
                        + " WHERE id = 'plntr0000001'");
        assertThat((BigDecimal) trial.get("credits_included")).isEqualByComparingTo("1000");
        assertThat(trial.get("config_version")).isEqualTo(1);

        // 审计：前后比例、重发/跳过清单与套餐计数同事务写入
        Map<String, Object> audit = jdbc.queryForMap(
                "SELECT actor_type, actor_id, subject_type, subject_id, metadata"
                        + " FROM system_audit_event WHERE action = 'admin.exchange-ratio.updated'");
        assertThat(audit.get("actor_type")).isEqualTo("operator");
        assertThat(audit.get("actor_id")).isEqualTo(operatorId);
        assertThat(audit.get("subject_type")).isEqualTo("exchange_ratio");
        assertThat(audit.get("subject_id")).isEqualTo("1");
        JsonNode metadata = JSON.readTree(String.valueOf(audit.get("metadata")));
        assertThat(metadata.path("before").path("ratio").isNull()).isTrue();
        assertThat(metadata.path("before").path("version").asInt()).isZero();
        assertThat(metadata.path("after").path("ratio").decimalValue()).isEqualByComparingTo("800");
        assertThat(metadata.path("after").path("version").asInt()).isEqualTo(1);
        assertThat(metadata.path("after").path("models_republished").get(0).asText()).isEqualTo("deepseek/a");
        assertThat(metadata.path("after").path("models_skipped").get(0).path("model_id").asText())
                .isEqualTo("deepseek/b");
        assertThat(metadata.path("after").path("plans_rederived").asInt()).isEqualTo(1);
        assertThat(metadata.path("after").path("plans_manual_kept").asInt()).isEqualTo(1);

        // 第二次变更：版本递增、审计记录前值 800
        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":900}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.plans_rederived").value(1));
        assertThat(jdbc.queryForObject(
                "SELECT credits_included FROM business_plan WHERE id = 'plndv0000001'",
                BigDecimal.class)).isEqualByComparingTo("26910.0000");
        assertThat(jdbc.queryForObject(
                "SELECT config_version FROM business_plan WHERE id = 'plndv0000001'",
                Integer.class)).isEqualTo(3);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.exchange-ratio.updated'",
                Integer.class)).isEqualTo(2);
        String secondMetadata = jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event WHERE action = 'admin.exchange-ratio.updated'"
                        + " AND subject_id = '2'", String.class);
        JsonNode second = JSON.readTree(secondMetadata);
        assertThat(second.path("before").path("ratio").decimalValue()).isEqualByComparingTo("800");
        assertThat(second.path("after").path("ratio").decimalValue()).isEqualByComparingTo("900");

        mvc.perform(get("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ratio").value(900.0))
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.updated_by").value(operatorId))
                .andExpect(jsonPath("$.affected.models_to_republish").value(1))
                .andExpect(jsonPath("$.affected.models_pending_future").value(1))
                .andExpect(jsonPath("$.affected.derived_plans").value(1))
                .andExpect(jsonPath("$.affected.manual_plans").value(1));
    }

    @Test
    void putRollsBackEntirelyWhenAnyModelRepricingFails() throws Exception {
        Instant now = Instant.now();
        seedPairedModel("deepseek/a", 1, "2", "500", "0", now.minusSeconds(3600), null);
        // 无供应商原价版本的孤儿平台价版本：触发重估失败，验证此前写入一并回滚
        PriceSeed.seedChatDescriptor(jdbc, "deepseek/z-orphan");
        PriceSeed.seedModelVersion(jdbc, "deepseek/z-orphan", 1, "1", "1000", "1", "0.1", "0.2", "2",
                null, "0", now.minusSeconds(3600), null);
        insertPlan("plndv0000001", "personal", "29.90", "1000", "derived", 1);

        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":800}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.containsString("供应商原价")));

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM system_exchange_ratio", Integer.class)).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.exchange-ratio.updated'",
                Integer.class)).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_price_version WHERE model_id = 'deepseek/a'",
                Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_provider_price_version WHERE model_id = 'deepseek/a'",
                Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT credits_included FROM business_plan WHERE id = 'plndv0000001'",
                BigDecimal.class)).isEqualByComparingTo("1000");
        assertThat(jdbc.queryForObject(
                "SELECT config_version FROM business_plan WHERE id = 'plndv0000001'",
                Integer.class)).isEqualTo(1);
    }

    @Test
    void modelPricePublishRejectsExchangeRatioFieldAndConflictWhenUnset() throws Exception {
        Instant now = Instant.now();
        PriceSeed.seedChatDescriptor(jdbc, "deepseek/a");
        PriceSeed.seedProviderAllPriced(jdbc, "deepseek/a", 1, "CNY", "每百万tokens",
                "1.7", "5.1", "0.17", "2.0", null);

        // 平台比例未设置：发布平台价 409 EXCHANGE_RATIO_UNSET，不写入
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/a\",\"coefficient\":1,"
                                + "\"effective_from\":\"" + now.minusSeconds(60) + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("EXCHANGE_RATIO_UNSET"));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_price_version", Integer.class)).isZero();

        // 请求携带 exchange_ratio 按已删除字段拒绝（无论比例是否设置）
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/a\",\"coefficient\":1,"
                                + "\"exchange_ratio\":1000,"
                                + "\"effective_from\":\"" + now.minusSeconds(60) + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        // 其他未登记字段同样拒绝
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/a\",\"coefficient\":1,\"unexpected\":true,"
                                + "\"effective_from\":\"" + now.minusSeconds(60) + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));

        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":1000}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/a\",\"coefficient\":1,"
                                + "\"exchange_ratio\":1000,"
                                + "\"effective_from\":\"" + now.minusSeconds(60) + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_price_version", Integer.class)).isZero();

        // 正常发布：服务端读取当前平台比例并冻结进版本
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/a\",\"coefficient\":1,"
                                + "\"effective_from\":\"" + now.minusSeconds(60) + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.exchange_ratio").value(1000.0))
                .andExpect(jsonPath("$.input_uncached_credits_per_mtok").value(1700.0));
        assertThat(jdbc.queryForObject(
                "SELECT exchange_ratio FROM business_model_price_version WHERE model_id = 'deepseek/a'",
                BigDecimal.class)).isEqualByComparingTo("1000");
    }

    private void seedPairedModel(String modelId, int rateVersion, String coefficient, String exchangeRatio,
            String minCharge, Instant effectiveFrom, Instant effectiveTo) {
        PriceSeed.seedChatDescriptor(jdbc, modelId);
        PriceSeed.seedProviderAllPriced(jdbc, modelId, rateVersion, "CNY", "每百万tokens",
                "1.7", "5.1", "0.17", "2.0", null);
        PriceSeed.seedModelVersion(jdbc, modelId, rateVersion, coefficient, exchangeRatio,
                "1.7", "0.17", "2.0", "5.1", null, minCharge, effectiveFrom, effectiveTo);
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
