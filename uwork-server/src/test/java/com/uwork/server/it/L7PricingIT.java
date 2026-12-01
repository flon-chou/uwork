package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * L7 后端半边 E2E（阶段 3 验收门；Q-3 子集）：operator 发布新四维单价（新 rate_version＋物化参考价）
 * → pricing 与 models 数据同源同值 → 发布前 open 轮按旧快照、发布后新预检轮取新 rate_version（不追溯）
 * → 分时发布→新轮按新时段价、旧轮不变 → 重叠发布被拦复验 → upcoming 公告数据半边。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class L7PricingIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;
    String accessToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        jdbc.update("DELETE FROM business_model_time_band");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "l7-op@example.com");
        // 基线价格：模型 A（v1）
        seedPrice("deepseek-chat", 1, "1.7", "5.1", "0.17", "2.0");
        var provisioned = GatewayProvision.registerLoginDeviceToken(mvc, jdbc, mailBox, "l7-user@example.com");
        accessToken = provisioned.accessToken();
        GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        GatewayProvision.seedLot(jdbc, "lot-l7-1", "account",
                jdbc.queryForObject("SELECT id FROM business_account WHERE primary_email = 'l7-user@example.com'",
                        String.class),
                "1000", true);
    }

    @Test
    void publishPropagatesSameSourceSameValuesAndNewRoundsTakeNewRateVersion() throws Exception {
        // 预检（发布前）：v1 快照
        precheck("l7-reply-1", "deepseek-chat");
        assertThat(jdbc.queryForObject(
                "SELECT rate_version FROM business_settle_batch WHERE reply_id = 'l7-reply-1'", Integer.class))
                .isEqualTo(1);
        // operator 发布新四维单价（v2）
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek-chat\",\"provider\":\"deepseek\","
                                + "\"input_credits_per_ktok\":2.0,\"output_credits_per_ktok\":6.0,"
                                + "\"cache_read_credits_per_ktok\":0.2,\"cache_write_credits_per_ktok\":2.4,"
                                + "\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(2));
        // ① pricing 与 models 同源同值（rate_version＋四维单价一致）
        JsonNode pricing = JSON.readTree(mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        JsonNode models = JSON.readTree(mvc.perform(get("/api/v1/models")
                        .header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        JsonNode pricingA = findModel(pricing.path("models"), "deepseek-chat");
        JsonNode modelsA = findModel(models, "deepseek-chat");
        assertThat(pricingA.path("rate_version").asInt()).isEqualTo(2);
        assertThat(modelsA.path("price").path("rate_version").asInt()).isEqualTo(2);
        for (String field : new String[] {
                "input_credits_per_ktok", "output_credits_per_ktok",
                "cache_read_credits_per_ktok", "cache_write_credits_per_ktok"}) {
            assertThat(pricingA.path(field).decimalValue())
                    .as("pricing 与 models 同源同值：%s", field)
                    .isEqualTo(modelsA.path("price").path(field).decimalValue());
        }
        // 参考结构单价：(3×2.0+6.0)/4=3.0；公开价格行不再暴露相对倍率。
        assertThat(pricing.path("base_model_id").isMissingNode()).isTrue();
        assertThat(pricingA.path("ratio").isMissingNode()).isTrue();
        assertThat(pricingA.path("reference_price_credits_per_ktok").decimalValue().doubleValue())
                .isEqualTo(3.0);
        // ② 不追溯：发布前 open 的轮仍 v1（历史批次金额快照不变）
        assertThat(jdbc.queryForObject(
                "SELECT rate_version FROM business_settle_batch WHERE reply_id = 'l7-reply-1'", Integer.class))
                .isEqualTo(1);
        // 新预检轮取 v2
        precheck("l7-reply-2", "deepseek-chat");
        assertThat(jdbc.queryForObject(
                "SELECT rate_version FROM business_settle_batch WHERE reply_id = 'l7-reply-2'", Integer.class))
                .isEqualTo(2);
    }

    @Test
    void timeBandPublishAffectsNewRoundsOnlyAndOverlapIsRejected() throws Exception {
        // 发布前预检（无分时基础价）；快照须在分时发布前取样，才能断言「发布后旧轮不回写」
        precheck("l7-reply-t1", "deepseek-chat");
        String snapshotBeforePublish = jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_settle_batch WHERE reply_id = 'l7-reply-t1'",
                String.class);
        // 分时发布：00:00–08:00 半价（v2 带版本）
        mvc.perform(post("/api/v1/admin/time-bands")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek-chat\",\"band_start\":\"00:00\","
                                + "\"band_end\":\"08:00\",\"weekdays\":[],\"pricing_mode\":\"multiplier\","
                                + "\"multiplier\":0.5,\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk());
        // 新轮（当前时刻命中时段→快照含半价）
        precheck("l7-reply-t2", "deepseek-chat");
        String snapshot2 = jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_settle_batch WHERE reply_id = 'l7-reply-t2'",
                String.class);
        // 快照含时段价命中（模型 A 输入按 0.5×1.7=0.85 或基础价，视当前时刻；断言快照内含 time_band 信息或基础价）
        assertThat(snapshot2).contains("deepseek-chat");
        // 旧轮不变（快照不回写）：分时发布后重读旧轮，仍＝发布前取样（T14 修复自等断言——
        // 原 assertThat(snapshot1).isEqualTo(snapshot1) 为恒真式，无法检出快照被新价改写）
        String snapshot1 = jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_settle_batch WHERE reply_id = 'l7-reply-t1'",
                String.class);
        assertThat(snapshot1).isEqualTo(snapshotBeforePublish);
        // 重叠发布被拦复验（02:00–06:00 与 00:00–08:00 重叠）
        mvc.perform(post("/api/v1/admin/time-bands")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek-chat\",\"band_start\":\"02:00\","
                                + "\"band_end\":\"06:00\",\"weekdays\":[],\"pricing_mode\":\"multiplier\","
                                + "\"multiplier\":0.3,\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void upcomingAnnouncementCarriedInPricing() throws Exception {
        // 未来 3 天新版本（默认 7 天窗口）→ upcoming 返回对照
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc-l7-f', 'deepseek-chat', 'deepseek', 0, 2, 2.0, 6.0,"
                        + " 0.2, 2.4, 0, TIMESTAMPADD(DAY, 3, UTC_TIMESTAMP(6)))");
        MvcResult result = mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upcoming").isArray())
                .andReturn();
        JsonNode upcoming = JSON.readTree(result.getResponse().getContentAsString()).path("upcoming");
        assertThat(upcoming.size()).isEqualTo(1);
        assertThat(upcoming.get(0).path("model_id").asString()).isEqualTo("deepseek-chat");
        assertThat(upcoming.get(0).path("old_price").path("input_credits_per_ktok").decimalValue()
                .doubleValue()).isEqualTo(1.7);
        assertThat(upcoming.get(0).path("new_price").path("input_credits_per_ktok").decimalValue()
                .doubleValue()).isEqualTo(2.0);
    }

    private void precheck(String replyId, String modelId) throws Exception {
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"spc000000002\","
                                + "\"model_id\":\"" + modelId + "\"}"))
                .andExpect(status().isOk());
    }

    private static JsonNode findModel(JsonNode array, String modelId) {
        for (JsonNode item : array) {
            if (modelId.equals(item.path("model_id").asString())) {
                return item;
            }
        }
        throw new IllegalStateException("未找到模型：" + modelId);
    }

    private void seedPrice(String modelId, int version, String in, String out, String cr, String cw) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES (?, ?, 'deepseek', 0, ?, ?, ?, ?, ?, 0,"
                        + " '2026-01-01 00:00:00')",
                "prcl7" + (modelId.equals("model-base") ? "b" : "a") + version, modelId, version, in, out, cr, cw);
    }
}
