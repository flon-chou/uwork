package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/** 分时发布：二选一模式校验与同模型同版本重叠拦截（REQ-BILLING-11 红验；跨零点展平比较）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class TimeBandAdminIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_time_band");
        jdbc.update("DELETE FROM business_model_price");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "timeband-admin-op@example.com");
    }

    @Test
    void modeMutualExclusionIsEnforced() throws Exception {
        // multiplier 模式缺 multiplier
        postBand("{\"model_id\":\"model-a\",\"band_start\":\"00:00\",\"band_end\":\"08:00\","
                        + "\"weekdays\":[],\"pricing_mode\":\"multiplier\",\"effective_from\":\"2026-01-01T00:00:00Z\"}")
                .andExpect(status().isBadRequest());
        // absolute 模式带 multiplier
        postBand("{\"model_id\":\"model-a\",\"band_start\":\"00:00\",\"band_end\":\"08:00\","
                        + "\"weekdays\":[],\"pricing_mode\":\"absolute\",\"multiplier\":0.5,"
                        + "\"input_credits_per_ktok\":1,\"output_credits_per_ktok\":1,"
                        + "\"effective_from\":\"2026-01-01T00:00:00Z\"}")
                .andExpect(status().isBadRequest());
        // absolute 模式缺单价
        postBand("{\"model_id\":\"model-a\",\"band_start\":\"00:00\",\"band_end\":\"08:00\","
                        + "\"weekdays\":[],\"pricing_mode\":\"absolute\","
                        + "\"effective_from\":\"2026-01-01T00:00:00Z\"}")
                .andExpect(status().isBadRequest());
    }

    @Test
    void overlappingBandPublishIsRejected() throws Exception {
        seedPrice();
        // 周一带
        postBand(nightBand("00:00", "08:00", "[1]")).andExpect(status().isOk());
        // 与周一 00:00–08:00 重叠（02:00–06:00 同周）→ 拒绝
        postBand(nightBand("02:00", "06:00", "[1]")).andExpect(status().isBadRequest());
        // 同时段不同星期（周二）放行
        postBand(nightBand("00:00", "08:00", "[2]")).andExpect(status().isOk());
        // 跨零点环绕 [22,24)∪[0,6) 与周一 00:00–08:00 在 [0,6) 相交 → 拒绝
        postBand(nightBand("22:00", "06:00", "[1]")).andExpect(status().isBadRequest());
        // 不重叠时段（08:00–12:00 全周）放行
        postBand(nightBand("08:00", "12:00", "[]")).andExpect(status().isOk());
        // 跨零点不与任何带相交（22:00–23:00 全周）放行
        postBand(nightBand("22:00", "23:00", "[]")).andExpect(status().isOk());

        Integer bands = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_time_band WHERE model_id = 'model-a'", Integer.class);
        assertThat(bands).isEqualTo(4);
    }

    @Test
    void sundayBandBindsToFuturePriceVersionResolvedByEffectiveFrom() throws Exception {
        seedPrice();
        jdbc.update("UPDATE business_model_price SET effective_to = '2026-12-06 00:00:00'"
                + " WHERE model_id = 'model-a' AND rate_version = 1");
        jdbc.update("INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                + " effective_from) VALUES ('prc00000002', 'model-a', 'deepseek', 1, 2,"
                + " 2.0, 6.0, 0.2, 2.4, 0.1, '2026-12-06 00:00:00')");
        String futureSunday = "{\"model_id\":\"model-a\",\"band_start\":\"09:00\","
                + "\"band_end\":\"10:00\",\"weekdays\":[7],\"pricing_mode\":\"multiplier\","
                + "\"multiplier\":0.8,\"effective_from\":\"2026-12-06T00:00:00Z\"}";

        postBand(futureSunday)
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.rate_version").value(2));
        Integer stored = jdbc.queryForObject(
                "SELECT rate_version FROM business_model_time_band WHERE model_id = 'model-a'",
                Integer.class);
        assertThat(stored).isEqualTo(2);

        postBand(futureSunday.replace("\"effective_from\"", "\"rate_version\":1,\"effective_from\""))
                .andExpect(status().isBadRequest());
    }

    @Test
    void publishIsAudited() throws Exception {
        seedPrice();
        postBand(nightBand("00:00", "08:00", "[]")).andExpect(status().isOk());
        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.time-band.published'",
                Integer.class);
        assertThat(audits).isEqualTo(1);
    }

    private org.springframework.test.web.servlet.ResultActions postBand(String body) throws Exception {
        return mvc.perform(post("/api/v1/admin/time-bands")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }

    private static String nightBand(String start, String end, String weekdays) {
        return "{\"model_id\":\"model-a\",\"band_start\":\""
                + start
                + "\",\"band_end\":\""
                + end
                + "\",\"weekdays\":"
                + weekdays
                + ",\"pricing_mode\":\"multiplier\",\"multiplier\":0.5,"
                + "\"effective_from\":\"2026-01-01T00:00:00Z\"}";
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000001', 'model-a', 'deepseek', 1, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, 0.1, '2026-01-01 00:00:00')");
    }
}
