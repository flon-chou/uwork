package com.uwork.server.it;

import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.commerce.pricing.service.PricingAnnounceConfig;
import com.uwork.server.it.support.PriceSeed;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

/** 公开价格接口与忙闲时段边界（US-PLT-08：时段只影响计价，不影响可用性与拦截逻辑；只暴露平台价）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PricingPublicIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired PriceModelQueryService queries;
    @Autowired PricingAnnounceConfig announceConfig;
    @Autowired DevLogMailSender mailBox;
    private String accessToken;

    @BeforeEach
    void clean() throws Exception {
        announceConfig.update(7, null, "test"); // 持久化配置跨用例复位（默认窗口；新版本行）
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "pricing-user@example.com");
        jdbc.update("DELETE FROM system_audit_event");
        PriceSeed.clear(jdbc);
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
    }

    @Test
    void pricingEndpointNeedsNoLoginAndCarriesPlatformTimeBands() throws Exception {
        seedPrice("model-a", 1, "1.7", "5.1", "0.17", "2.0");
        seedPrice("model-c", 1, "0.21", "0.84", "0", "0");
        seedBand("model-a", "00:00", "08:00", "0.85", "2.55", "0.085", "1");

        mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.base_model_id").doesNotExist())
                .andExpect(jsonPath("$.models").isArray())
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')].time_bands").isArray())
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')].time_bands[0]"
                        + ".input_uncached_credits_per_mtok").value(850.0))
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')].time_bands[0]"
                        + ".output_credits_per_mtok").value(2550.0))
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')]"
                        + ".reference_price_credits_per_mtok").doesNotExist())
                // 默认画像 0.6/0.4：0.6×1700 + 0.4×5100 = 3060；3060 ÷ 800 = 3.825
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')]"
                        + ".reference_multiplier").value(3.825))
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')].coefficient").doesNotExist());
    }

    @Test
    void resolvedPlatformPricesFallBackToBaseOutsideBandAndApplyBandInside() {
        seedPrice("model-a", 1, "1.7", "5.1", "0.17", "2.0");
        seedBand("model-a", "00:00", "08:00", "0.85", "2.55", "0.085", "1");
        // 时段按北京时间（UTC+8）：北京时间 02:00 = UTC 前一日 18:00；北京时间 12:00 = UTC 04:00
        Instant night = LocalDate.of(2026, 11, 19).atTime(18, 0).toInstant(ZoneOffset.UTC);
        Instant day = LocalDate.of(2026, 11, 20).atTime(4, 0).toInstant(ZoneOffset.UTC);

        assertThat(platformInputAt("model-a", night)).isEqualByComparingTo("850");
        assertThat(platformInputAt("model-a", day)).isEqualByComparingTo("1700");
    }

    @Test
    void upcomingFieldCarriesFutureVersionAndOldNewComparison() throws Exception {
        seedPrice("model-a", 1, "1.7", "5.1", "0.17", "2.0");
        // 无未来版本：upcoming 字段不出现
        mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upcoming").doesNotExist());
        // 未来 3 天内新版本（默认提前 7 天窗口内）→ 返回新旧对照
        Instant inThreeDays = Instant.now().plus(Duration.ofDays(3));
        PriceSeed.seedFullVersion(jdbc, "model-a", 2, "2.0", "6.0", "0.2", "2.4", "0", inThreeDays);
        mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upcoming").isArray())
                .andExpect(jsonPath("$.upcoming[0].model_id").value("model-a"))
                .andExpect(jsonPath("$.upcoming[0].rate_version").value(2))
                .andExpect(jsonPath("$.upcoming[0].old_price.input_uncached_credits_per_mtok").value(1700.0))
                .andExpect(jsonPath("$.upcoming[0].new_price.input_uncached_credits_per_mtok").value(2000.0))
                .andExpect(jsonPath("$.upcoming[0].new_price.coefficient").doesNotExist());
        // 超出提前窗口（30 天后）不出现
        jdbc.update("DELETE FROM business_model_price_version WHERE model_id = 'model-a' AND rate_version = 2");
        jdbc.update("DELETE FROM business_provider_price_version WHERE model_id = 'model-a' AND rate_version = 2");
        Instant inThirtyDays = Instant.now().plus(Duration.ofDays(30));
        PriceSeed.seedFullVersion(jdbc, "model-a", 3, "3.0", "9.0", "0.3", "3.6", "0", inThirtyDays);
        mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upcoming").doesNotExist());
    }

    @Test
    void pricingConfigIsOperatorOnlyAndUpdateAudited() throws Exception {
        seedPrice("model-a", 1, "1.7", "5.1", "0.17", "2.0");
        // 默认 7
        mvc.perform(get("/api/v1/admin/pricing-config"))
                .andExpect(status().isUnauthorized());
        String operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "pricing-op@example.com");
        mvc.perform(get("/api/v1/admin/pricing-config")
                        .header("Authorization", "Bearer " + operatorToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.announce_lead_days").value(7));
        // PUT 改提前天数（写审计）→ upcoming 窗口即时变化
        mvc.perform(MockMvcRequestBuilders
                        .put("/api/v1/admin/pricing-config")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"announce_lead_days\":31}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.announce_lead_days").value(31));
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.pricing-config.updated'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
        Instant inThirtyDays = Instant.now().plus(Duration.ofDays(30));
        PriceSeed.seedFullVersion(jdbc, "model-a", 4, "3.0", "9.0", "0.3", "3.6", "0", inThirtyDays);
        mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upcoming[0].rate_version").value(4));
        // 越界拒绝
        mvc.perform(MockMvcRequestBuilders
                        .put("/api/v1/admin/pricing-config")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"announce_lead_days\":200}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void modelsWithoutOverlayExposeAdapterDefaultsAndRemainUnavailable() throws Exception {
        seedPrice("deepseek-chat", 1, "1.7", "5.1", "0.17", "2.0");
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        jdbc.update("DELETE FROM business_model_overlay WHERE model_id = 'deepseek-chat'");

        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='deepseek-chat')].label").value("Deepseek-Chat"))
                .andExpect(jsonPath("$[?(@.model_id=='deepseek-chat')].default_level")
                        .value(org.hamcrest.Matchers.contains(org.hamcrest.Matchers.nullValue())))
                .andExpect(jsonPath("$[?(@.model_id=='deepseek-chat')].is_available").value(false))
                .andExpect(jsonPath("$[?(@.model_id=='deepseek-chat')].context_size").doesNotExist())
                .andExpect(jsonPath("$[?(@.model_id=='deepseek-chat')].default_window_tokens").doesNotExist());
    }

    @Test
    void timeBandDoesNotAffectModelAvailability() throws Exception {
        seedPrice("deepseek-chat", 1, "1.7", "5.1", "0.17", "2.0");
        seedBand("deepseek-chat", "00:00", "08:00", "0.85", "2.55", "0.085", "1");
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='deepseek-chat')].is_available").value(true));
        // 白天时段模型照常可计价（无命中回落基础价，无拦截）
        var effective = queries.effectiveAt("deepseek-chat",
                LocalDate.of(2026, 11, 20).atTime(12, 0).toInstant(ZoneOffset.UTC)).orElseThrow();
        var resolved = PriceModelCalculator.resolveProviderPrices(
                effective.providerPrice(), effective.tiers(), effective.timeBands(), 1000,
                LocalDate.of(2026, 11, 20).atTime(4, 0).toInstant(ZoneOffset.UTC), false);
        assertThat(resolved.output()).isEqualByComparingTo("5.1");
    }

    private BigDecimal platformInputAt(String modelId, Instant at) {
        var effective = queries.effectiveAt(modelId, at).orElseThrow();
        ModelPriceVersionDO platform = effective.platformPrice();
        var resolved = PriceModelCalculator.resolveProviderPrices(
                effective.providerPrice(), effective.tiers(), effective.timeBands(), 1000, at, false);
        return PriceModelCalculator.platformFromResolved(
                resolved.inputUncached(), platform.exchangeRatio(), platform.coefficient());
    }

    private void seedPrice(
            String modelId, int rateVersion, String in, String out, String cacheRead, String cacheWrite) {
        PriceSeed.seedFullVersion(jdbc, modelId, rateVersion, in, out, cacheRead, cacheWrite, "0",
                Instant.parse("2026-01-01T00:00:00Z"));
    }

    private void seedBand(
            String modelId, String start, String end,
            String input, String output, String cacheRead, String cacheWrite) {
        PriceSeed.seedBand(jdbc, modelId, 1, "idle", start, end, "[]",
                input, output, cacheRead, cacheWrite);
    }
}
