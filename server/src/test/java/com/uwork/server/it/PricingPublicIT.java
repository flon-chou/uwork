package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.pricing.dto.DimensionPrices;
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
@SpringBootTest(properties = "pricing.base_model_id=model-c")
@AutoConfigureMockMvc
class PricingPublicIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.pricing.PriceAdminService priceAdmin;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    private String accessToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "pricing-user@example.com");
        jdbc.update("DELETE FROM system_audit_event");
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
                .andExpect(jsonPath("$.base_model_id").value("model-c"))
                .andExpect(jsonPath("$.models").isArray())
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
    void timeBandDoesNotAffectModelAvailability() throws Exception {
        seedPrice("model-a", 1, "1.7", "5.1", "0.17", "2.0");
        seedBand("model-a", "00:00", "08:00", 0.5);
        jdbc.update(
                "INSERT INTO business_model_overlay (model_id, is_available, level_map)"
                        + " VALUES ('model-a', 1, '{}')");
        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='model-a')].is_available").value(true));
        // 白天时段模型照常可计价（无命中回落基础价，无拦截）
        DimensionPrices day = priceAdmin.currentPrices(
                "model-a", LocalDate.of(2026, 11, 20).atTime(12, 0).toInstant(ZoneOffset.UTC));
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
                "prc" + modelId + rateVersion,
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
