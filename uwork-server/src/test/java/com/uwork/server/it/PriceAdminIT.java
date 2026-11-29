package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.pricing.service.PriceAdminService;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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

/** 单价版本化发布与参考结构单价物化（US-PLT-07 后端半边：发布即新版本、历史不追溯）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PriceAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.commerce.pricing.service.PriceAdminService priceAdmin;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_provider_price");
        jdbc.update("DELETE FROM business_billing_item");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "price-admin-op@example.com");
    }

    @Test
    void publishIncrementsRateVersionAndDoesNotRetractHistory() throws Exception {
        publishPrice("model-c", "0.21", "0.84", "0", "0", Instant.now().minusSeconds(3600), null);
        publishPrice("model-a", "1.7", "5.1", "0.17", "2.0", Instant.now().minusSeconds(3600), null);

        // 改价：发布新版本（effective_from=now），旧版本 effective_to 封口，历史时点仍取旧值
        publishPrice("model-a", "2.0", "6.0", "0.20", "2.4", Instant.now(), null);

        Integer oldTo = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_price WHERE model_id = 'model-a'"
                        + " AND rate_version = 1 AND effective_to IS NOT NULL",
                Integer.class);
        assertThat(oldTo).isEqualTo(1);

        var historical = priceAdmin.currentPrices("model-a", Instant.now().minusSeconds(1800));
        assertThat(historical.inputPerKtok().doubleValue()).isEqualTo(1.7);
        var current = priceAdmin.currentPrices("model-a", Instant.now().plusSeconds(60));
        assertThat(current.inputPerKtok().doubleValue()).isEqualTo(2.0);

        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.price.published'",
                Integer.class);
        assertThat(audits).isEqualTo(3);
    }

    @Test
    void publishResponseReturnsRateVersionForSubsequentTimeBand() throws Exception {
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"model-a\",\"provider\":\"deepseek\","
                                + "\"cache_in_prompt_tokens\":false,\"input_credits_per_ktok\":1.7,"
                                + "\"output_credits_per_ktok\":5.1,\"effective_from\":"
                                + "\"2026-12-06T00:00:00Z\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(1));
    }

    @Test
    void pricingViewIsPublicAndMaterializesReferencePrices() throws Exception {
        publishPrice("model-c", "0.21", "0.84", "0", "0", Instant.now().minusSeconds(3600), null);
        publishPrice("model-a", "1.7", "5.1", "0.17", "2.0", Instant.now().minusSeconds(3600), null);
        publishPrice("model-a", "1.7", "5.1", "0.17", "2.0", Instant.now().minusSeconds(1800), null);

        MvcResult result = mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.base_model_id").doesNotExist())
                .andExpect(jsonPath("$.models").isArray())
                .andReturn();
        JsonNode body = JSON.readTree(result.getResponse().getContentAsString());
        assertThat(body.path("rate_version").asInt()).isGreaterThanOrEqualTo(2);
        java.util.Map<String, JsonNode> byId = new java.util.LinkedHashMap<>();
        body.path("models").forEach(node -> byId.put(node.path("model_id").asText(), node));
        // 参考结构单价：(3×输入＋输出)÷4；模型 A＝2.55，模型 C＝0.3675。
        assertThat(byId.get("model-a").path("ratio").isMissingNode()).isTrue();
        assertThat(byId.get("model-c").path("ratio").isMissingNode()).isTrue();
        assertThat(byId.get("model-a").path("reference_price_credits_per_ktok").asDouble())
                .isEqualTo(2.55);
        assertThat(byId.get("model-c").path("reference_price_credits_per_ktok").asDouble())
                .isEqualTo(0.3675);
        assertThat(byId.get("model-a").path("rate_version").asInt()).isEqualTo(2);
        assertThat(byId.get("model-a").path("min_charge_credits")).isNotNull();
    }

    @Test
    void providerPriceAndBillingItemPublish() throws Exception {
        mvc.perform(post("/api/v1/admin/provider-prices")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"provider\":\"deepseek\",\"model_id\":\"model-a\",\"currency\":\"CNY\","
                                + "\"input_per_mtok\":1.0,\"output_per_mtok\":3.0,"
                                + "\"effective_from\":\"2026-11-01T00:00:00Z\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.published").value(true));
        Integer providerRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_provider_price WHERE provider = 'deepseek'", Integer.class);
        assertThat(providerRows).isEqualTo(1);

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

    private void publishPrice(
            String modelId,
            String input,
            String output,
            String cacheRead,
            String cacheWrite,
            Instant effectiveFrom,
            Instant effectiveTo)
            throws Exception {
        String body = "{\"model_id\":\""
                + modelId
                + "\",\"provider\":\"deepseek\",\"cache_in_prompt_tokens\":"
                + (modelId.equals("model-a"))
                + ",\"input_credits_per_ktok\":"
                + input
                + ",\"output_credits_per_ktok\":"
                + output
                + ",\"cache_read_credits_per_ktok\":"
                + cacheRead
                + ",\"cache_write_credits_per_ktok\":"
                + cacheWrite
                + ",\"min_charge_credits\":0.1,\"effective_from\":\""
                + effectiveFrom
                + "\""
                + (effectiveTo == null ? "" : ",\"effective_to\":\"" + effectiveTo + "\"")
                + "}";
        mvc.perform(post("/api/v1/admin/model-prices")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());
    }
}
