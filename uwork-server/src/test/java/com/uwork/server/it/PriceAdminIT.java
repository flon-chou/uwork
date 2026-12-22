package com.uwork.server.it;

import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import java.time.Instant;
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

/** 价格三层管理端发布（供应商原价 → 模型系数 → 平台价：发布即新版本、历史不追溯、参考价已删除）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PriceAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired PriceModelQueryService queries;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_price_version");
        jdbc.update("DELETE FROM business_provider_price_tier");
        jdbc.update("DELETE FROM business_provider_price_time_band");
        jdbc.update("DELETE FROM business_provider_price_version");
        jdbc.update("DELETE FROM business_billing_item");
        jdbc.update("DELETE FROM system_exchange_ratio");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "price-admin-op@example.com");
        setRatio("1000");
    }

    private void setRatio(String ratio) throws Exception {
        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":" + ratio + "}"))
                .andExpect(status().isOk());
    }

    @Test
    void publishIncrementsRateVersionAndDoesNotRetractHistory() throws Exception {
        publishProvider("deepseek/model-a", "CNY", "1.7", "5.1", "0.17", "2.0");
        Instant t0 = Instant.parse("2026-12-01T00:00:00Z");
        publishModel("deepseek/model-a", "1", "0.1", t0);
        // 改系数：新版本立即生效，旧版本封口，历史时点仍取旧值
        Instant t1 = Instant.parse("2026-12-02T00:00:00Z");
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/model-a\",\"coefficient\":2,"
                                + "\"min_charge_credits\":0.2,"
                                + "\"effective_from\":\"" + t1 + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(2));

        ModelPriceVersionDO old = queries.findEffectiveModelPrice("deepseek/model-a", t0.plusSeconds(60))
                .orElseThrow();
        assertThat(old.rateVersion()).isEqualTo(1);
        assertThat(old.effectiveTo()).isEqualTo(t1);
        assertThat(old.inputUncachedCreditsPerMtok()).isEqualByComparingTo("1700");
        var current = queries.effectiveAt("deepseek/model-a", t1.plusSeconds(60)).orElseThrow();
        assertThat(current.platformPrice().rateVersion()).isEqualTo(2);
        // 平台价 = 原价 × 兑换比例 × 系数：1.7 × 1000 × 2 = 3400（积分/百万 token）
        assertThat(current.platformPrice().inputUncachedCreditsPerMtok()).isEqualByComparingTo("3400");
        // 改系数生成新共享版本：原价版本复制到新版本号（原价数值不变），历史 v1 原价版本保留可回放
        assertThat(current.providerPrice().rateVersion()).isEqualTo(2);
        assertThat(current.providerPrice().inputUncachedPrice()).isEqualByComparingTo("1.7");

        Integer modelAudits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.price.published'",
                Integer.class);
        assertThat(modelAudits).isEqualTo(2);
        Integer providerAudits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.provider-price.published'",
                Integer.class);
        assertThat(providerAudits).isEqualTo(1);
    }

    @Test
    void publishResponseReturnsRateVersionAndDerivedPlatformPrices() throws Exception {
        publishProvider("deepseek/model-a", "USD", "3", "6", "0.3", "0");
        // 平台兑换比例改为 7（此时尚无平台价版本，不触发重估）：发布请求不再携带兑换比例，服务端读取当前比例并冻结
        setRatio("7");
        MvcResult result = mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/model-a\",\"coefficient\":2,"
                                + "\"effective_from\":\"2026-12-06T00:00:00Z\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(1))
                .andReturn();
        JsonNode body = JSON.readTree(result.getResponse().getContentAsString());
        // 3 × 7 × 2 = 42；6 × 7 × 2 = 84（积分/百万 token）
        assertThat(body.path("input_uncached_credits_per_mtok").decimalValue()).isEqualByComparingTo("42");
        assertThat(body.path("output_credits_per_mtok").decimalValue()).isEqualByComparingTo("84");
        assertThat(body.path("cache_write_credits_per_mtok").decimalValue()).isEqualByComparingTo("0");
    }

    @Test
    void pricingViewIsPublicAndExposesOnlyPlatformPrices() throws Exception {
        publishProvider("deepseek/model-a", "CNY", "1.7", "5.1", "0.17", "2.0");
        publishModel("deepseek/model-a", "1", "0.1", Instant.parse("2026-01-01T00:00:00Z"));

        MvcResult result = mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.base_model_id").doesNotExist())
                .andExpect(jsonPath("$.models").isArray())
                .andReturn();
        JsonNode body = JSON.readTree(result.getResponse().getContentAsString());
        JsonNode model = body.path("models").get(0);
        assertThat(model.path("model_id").asString()).isEqualTo("deepseek/model-a");
        assertThat(model.path("provider").asString()).isEqualTo("deepseek");
        assertThat(model.path("rate_version").asInt()).isEqualTo(1);
        assertThat(model.path("input_uncached_credits_per_mtok").decimalValue()).isEqualByComparingTo("1700");
        assertThat(model.path("output_credits_per_mtok").decimalValue()).isEqualByComparingTo("5100");
        assertThat(model.path("cache_read_credits_per_mtok").decimalValue()).isEqualByComparingTo("170");
        assertThat(model.path("cache_write_credits_per_mtok").decimalValue()).isEqualByComparingTo("2000");
        assertThat(model.path("min_charge_credits").isMissingNode()).isFalse();
        // 默认画像 0.6/0.4：0.6×1700 + 0.4×5100 = 3060；3060 ÷ 800 = 3.825
        assertThat(model.path("reference_multiplier").decimalValue()).isEqualByComparingTo("3.825");
        // 公开面不得暴露原价/系数/兑换比例/参考价
        assertThat(model.has("coefficient")).isFalse();
        assertThat(model.has("exchange_ratio")).isFalse();
        assertThat(model.has("provider_price")).isFalse();
        assertThat(model.has("reference_price_credits_per_mtok")).isFalse();
        assertThat(model.has("time_bands")).isTrue();
        assertThat(model.has("tiers")).isTrue();
    }

    @Test
    void outOfOrderEffectiveTimeIsRejectedWithBadRequest() throws Exception {
        publishProvider("deepseek/model-a", "CNY", "1.7", "5.1", "0.17", "2.0");
        Instant now = Instant.now();
        publishModel("deepseek/model-a", "1", "0.1", now.minusSeconds(60));
        publishModel("deepseek/model-a", "2", "0.1", now.plusSeconds(3 * 86400));
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/model-a\",\"coefficient\":3,"
                                + "\"effective_from\":\""
                                + now.plusSeconds(86400) + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.containsString("严格晚于")));
        JsonNode pricing = JSON.readTree(mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertThat(pricing.path("models")).hasSize(1);
        assertThat(pricing.path("upcoming")).hasSize(1);
        assertThat(pricing.path("upcoming").get(0).path("rate_version").asInt()).isEqualTo(2);
    }

    @Test
    void providerPriceAndBillingItemPublish() throws Exception {
        mvc.perform(post("/api/v1/admin/provider-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/model-a\",\"currency\":\"CNY\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"priced\",\"input_uncached_price\":1.0,"
                                + "\"cache_read_state\":\"declared_free\",\"cache_read_price\":null,"
                                + "\"cache_write_state\":\"missing\",\"cache_write_price\":null,"
                                + "\"output_state\":\"priced\",\"output_price\":3.0}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.model_id").value("deepseek/model-a"))
                .andExpect(jsonPath("$.rate_version").value(1));
        Integer providerRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_provider_price_version WHERE model_id = 'deepseek/model-a'",
                Integer.class);
        assertThat(providerRows).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT cache_write_state FROM business_provider_price_version WHERE model_id = 'deepseek/model-a'",
                String.class)).isEqualTo("missing");
        // 旧表已由 V24 退役（DROP TABLE），新发布只写新表
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
                + " AND table_name IN ('business_provider_price','business_model_price')", Integer.class)).isZero();

        mvc.perform(post("/api/v1/admin/billing-items")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"item_key\":\"web_search\",\"credits_per_unit\":2,"
                                + "\"effective_from\":\"2026-11-01T00:00:00Z\"}"))
                .andExpect(status().isOk());
        Double credits = jdbc.queryForObject(
                "SELECT credits_per_unit FROM business_billing_item WHERE item_key = 'web_search'",
                Double.class);
        assertThat(credits).isEqualTo(2.0);
        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action IN"
                        + " ('admin.provider-price.published','admin.billing-item.published')",
                Integer.class);
        assertThat(audits).isEqualTo(2);
    }

    private void publishProvider(
            String modelId, String currency, String input, String output, String cacheRead, String cacheWrite)
            throws Exception {
        mvc.perform(post("/api/v1/admin/provider-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + modelId + "\",\"currency\":\"" + currency + "\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"priced\",\"input_uncached_price\":" + input + ","
                                + "\"cache_read_state\":\"priced\",\"cache_read_price\":" + cacheRead + ","
                                + "\"cache_write_state\":\"priced\",\"cache_write_price\":" + cacheWrite + ","
                                + "\"output_state\":\"priced\",\"output_price\":" + output + "}"))
                .andExpect(status().isOk());
    }

    private void publishModel(
            String modelId, String coefficient, String minCharge, Instant effectiveFrom)
            throws Exception {
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"" + modelId + "\",\"coefficient\":" + coefficient + ","
                                + "\"min_charge_credits\":" + minCharge + ","
                                + "\"effective_from\":\"" + effectiveFrom + "\"}"))
                .andExpect(status().isOk());
    }
}
