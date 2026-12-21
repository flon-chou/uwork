package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.pricing.service.PriceAdminService;
import com.uwork.server.common.ShortId;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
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

/** 公开价格接口与分时边界（US-PLT-08：分时只影响计价，不影响可用性与拦截逻辑）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PricingPublicIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.commerce.pricing.service.PriceAdminService priceAdmin;
    @Autowired com.uwork.server.commerce.pricing.service.PricingAnnounceConfig announceConfig;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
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
        jdbc.update("DELETE FROM business_provider_price");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_model_time_band");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
    }

    @Test
    void pricingEndpointNeedsNoLoginAndCarriesTimeBands() throws Exception {
        seedPrice("model-a", 1, "1.7", "5.1", "0.17", "2.0");
        seedPrice("model-c", 1, "0.21", "0.84", "0", "0");
        seedBand("model-a", "00:00", "08:00", 0.5);

        mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.base_model_id").doesNotExist())
                .andExpect(jsonPath("$.models").isArray())
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')].ratio").doesNotExist())
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')]"
                                + ".reference_price_credits_per_ktok").value(2.55))
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')].time_bands").isArray())
                .andExpect(jsonPath("$.models[?(@.model_id=='model-a')].time_bands[0].multiplier")
                        .value(0.5));
    }

    @Test
    void currentPricesFallBackToBaseOutsideBandAndApplyBandInside() {
        seedPrice("model-a", 1, "1.7", "5.1", "0.17", "2.0");
        seedBand("model-a", "00:00", "08:00", 0.5);
        Instant night = LocalDate.of(2026, 11, 20).atTime(2, 0).toInstant(ZoneOffset.UTC);
        Instant day = LocalDate.of(2026, 11, 20).atTime(12, 0).toInstant(ZoneOffset.UTC);

        DimensionPrices nightPrices = priceAdmin.currentPrices("model-a", night);
        assertThat(nightPrices.inputPerKtok().doubleValue()).isEqualTo(0.85);
        DimensionPrices dayPrices = priceAdmin.currentPrices("model-a", day);
        assertThat(dayPrices.inputPerKtok().doubleValue()).isEqualTo(1.7);
    }

    @Test
    void upcomingFieldCarriesFutureVersionAndOldNewComparison() throws Exception {
        seedPrice("model-a", 1, "1.7", "5.1", "0.17", "2.0");
        // 无未来版本：upcoming 字段不出现
        mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upcoming").doesNotExist());
        // 未来 3 天内新版本（默认提前 7 天窗口内）→ 返回新旧对照
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc-future', 'model-a', 'deepseek', 0, 2,"
                        + " 2.0, 6.0, 0.2, 2.4, 0, TIMESTAMPADD(DAY, 3, UTC_TIMESTAMP(6)))");
        mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upcoming").isArray())
                .andExpect(jsonPath("$.upcoming[0].model_id").value("model-a"))
                .andExpect(jsonPath("$.upcoming[0].rate_version").value(2))
                .andExpect(jsonPath("$.upcoming[0].old_price.input_credits_per_ktok").value(1.7))
                .andExpect(jsonPath("$.upcoming[0].new_price.input_credits_per_ktok").value(2.0));
        // 超出提前窗口（30 天后）不出现
        jdbc.update("DELETE FROM business_model_price WHERE id = 'prc-future'");
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc-far', 'model-a', 'deepseek', 0, 3,"
                        + " 3.0, 9.0, 0.3, 3.6, 0, TIMESTAMPADD(DAY, 30, UTC_TIMESTAMP(6)))");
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
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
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
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc-far2', 'model-a', 'deepseek', 0, 4,"
                        + " 3.0, 9.0, 0.3, 3.6, 0, TIMESTAMPADD(DAY, 30, UTC_TIMESTAMP(6)))");
        mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upcoming[0].rate_version").value(4));
        // 越界拒绝
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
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

        // 无 overlay＝pending_config：默认中档、自动命名、不可用（ModelsController 回落语义）。
        // 能力字段（context_size/default_window_tokens）已随模型能力真源收敛移出消费面
        // （上游 ba92bee/7058be9），/api/v1/models 不再携带——反向断言锁收敛后契约，防回潜。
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
        seedBand("deepseek-chat", "00:00", "08:00", 0.5);
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='deepseek-chat')].is_available").value(true));
        // 白天时段模型照常可计价（无命中回落基础价，无拦截）
        DimensionPrices day = priceAdmin.currentPrices(
                "deepseek-chat", LocalDate.of(2026, 11, 20).atTime(12, 0).toInstant(ZoneOffset.UTC));
        assertThat(day.outputPerKtok().doubleValue()).isEqualTo(5.1);
    }

    private void seedPrice(
            String modelId, int rateVersion, String in, String out, String cacheRead, String cacheWrite) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES (?, ?, 'deepseek', 0, ?, ?, ?, ?, ?, 0,"
                        + " '2026-01-01 00:00:00')",
                ShortId.next(),
                modelId,
                rateVersion,
                in,
                out,
                cacheRead,
                cacheWrite);
    }

    private void seedBand(String modelId, String start, String end, double multiplier) {
        jdbc.update(
                "INSERT INTO business_model_time_band (id, model_id, band_start, band_end, weekdays,"
                        + " pricing_mode, multiplier, rate_version, effective_from, status)"
                        + " VALUES ('tbd00000001', ?, ?, ?, '[]', 'multiplier', ?, 1,"
                        + " '2026-01-01 00:00:00', 'active')",
                modelId,
                start,
                end,
                multiplier);
    }
}
