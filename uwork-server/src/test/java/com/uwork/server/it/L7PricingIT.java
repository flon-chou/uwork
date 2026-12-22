package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.it.support.PriceSeed;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.time.Duration;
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

/**
 * L7 后端半边 E2E：供应商原价 → 模型系数 → 平台价版本发布 → pricing 与 models 数据同源同值 →
 * 发布前 open 轮按旧快照、发布后新预检轮取新 rate_version（不追溯）→ 忙闲时段随原价版本冻结 →
 * 重叠时段被拦 → upcoming 公告数据半边；参考价已全平台删除。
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
        PriceSeed.clear(jdbc);
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM system_exchange_ratio");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "l7-op@example.com");
        // 平台兑换比例（尚无平台价版本，不触发重估）；显式测试输入 1000 → 平台价 = 原价 × 1000（积分/百万 token）
        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":1000}"))
                .andExpect(status().isOk());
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
        // 发布新供应商原价版本（2.0/6.0/0.2/2.4）
        mvc.perform(post("/api/v1/admin/provider-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek-chat\",\"currency\":\"USD\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"priced\",\"input_uncached_price\":2.0,"
                                + "\"cache_read_state\":\"priced\",\"cache_read_price\":0.2,"
                                + "\"cache_write_state\":\"priced\",\"cache_write_price\":2.4,"
                                + "\"output_state\":\"priced\",\"output_price\":6.0}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(2));
        // 发布模型系数生成平台价版本（系数 1、平台当前比例 1000 → 平台价 = 原价 × 1000）
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek-chat\",\"coefficient\":1,"
                                + "\"effective_from\":\"2026-01-02T00:00:00Z\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(2));
        // ① pricing 与 models 同源同值（rate_version＋四维平台价一致）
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
                "input_uncached_credits_per_mtok", "output_credits_per_mtok",
                "cache_read_credits_per_mtok", "cache_write_credits_per_mtok"}) {
            assertThat(pricingA.path(field).decimalValue())
                    .as("pricing 与 models 同源同值：%s", field)
                    .isEqualTo(modelsA.path("price").path(field).decimalValue());
        }
        // 参考价全平台删除：公开价格行不暴露参考价/系数/兑换比例/原价
        assertThat(pricing.path("base_model_id").isMissingNode()).isTrue();
        assertThat(pricingA.has("reference_price_credits_per_mtok")).isFalse();
        assertThat(pricingA.has("coefficient")).isFalse();
        assertThat(pricingA.has("exchange_ratio")).isFalse();
        assertThat(pricingA.has("provider_price")).isFalse();
        assertThat(modelsA.path("price").has("cache_in_prompt_tokens")).isFalse();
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
        // 发布前预检（无时段基础价）；快照须在时段发布前取样，才能断言「发布后旧轮不回写」
        precheck("l7-reply-t1", "deepseek-chat");
        String snapshotBeforePublish = jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_settle_batch WHERE reply_id = 'l7-reply-t1'",
                String.class);
        // 新原价版本带忙闲时段：00:00–08:00 半价（平台价由系数与兑换比例推导）
        mvc.perform(post("/api/v1/admin/provider-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek-chat\",\"currency\":\"USD\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"priced\",\"input_uncached_price\":1.7,"
                                + "\"cache_read_state\":\"priced\",\"cache_read_price\":0.17,"
                                + "\"cache_write_state\":\"priced\",\"cache_write_price\":2.0,"
                                + "\"output_state\":\"priced\",\"output_price\":5.1,"
                                + "\"time_bands\":[{\"band_name\":\"idle\",\"band_start\":\"00:00\","
                                + "\"band_end\":\"08:00\",\"weekdays\":[],"
                                + "\"input_uncached_price\":0.85,\"cache_read_price\":0.085,"
                                + "\"cache_write_price\":1.0,\"output_price\":2.55}]}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/model-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek-chat\",\"coefficient\":1,"
                                + "\"effective_from\":\"2026-01-02T00:00:00Z\"}"))
                .andExpect(status().isOk());
        // 新轮快照含时段信息
        precheck("l7-reply-t2", "deepseek-chat");
        String snapshot2 = jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_settle_batch WHERE reply_id = 'l7-reply-t2'",
                String.class);
        assertThat(snapshot2).contains("\"band_name\"").contains("idle");
        // 旧轮不变（快照不回写）
        String snapshot1 = jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_settle_batch WHERE reply_id = 'l7-reply-t1'",
                String.class);
        assertThat(snapshot1).isEqualTo(snapshotBeforePublish);
        assertThat(snapshot1).doesNotContain("\"band_name\"");
        // 重叠时段发布被拦（02:00–06:00 与 00:00–08:00 重叠）
        mvc.perform(post("/api/v1/admin/provider-prices")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek-chat\",\"currency\":\"USD\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"priced\",\"input_uncached_price\":1.7,"
                                + "\"cache_read_state\":\"priced\",\"cache_read_price\":0.17,"
                                + "\"cache_write_state\":\"priced\",\"cache_write_price\":2.0,"
                                + "\"output_state\":\"priced\",\"output_price\":5.1,"
                                + "\"time_bands\":["
                                + "{\"band_name\":\"idle\",\"band_start\":\"00:00\",\"band_end\":\"08:00\","
                                + "\"weekdays\":[],\"input_uncached_price\":0.85,"
                                + "\"cache_read_price\":0.085,\"cache_write_price\":1.0,\"output_price\":2.55},"
                                + "{\"band_name\":\"peak\",\"band_start\":\"02:00\",\"band_end\":\"06:00\","
                                + "\"weekdays\":[],\"input_uncached_price\":1.7,"
                                + "\"cache_read_price\":0.17,\"cache_write_price\":2.0,\"output_price\":5.1}]}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void upcomingAnnouncementCarriedInPricing() throws Exception {
        // 未来 3 天新版本（默认 7 天窗口）→ upcoming 返回新旧平台价对照
        Instant inThreeDays = Instant.now().plus(Duration.ofDays(3));
        PriceSeed.seedFullVersion(jdbc, "deepseek-chat", 2, "2.0", "6.0", "0.2", "2.4", "0", inThreeDays);
        MvcResult result = mvc.perform(get("/api/v1/pricing"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upcoming").isArray())
                .andReturn();
        JsonNode upcoming = JSON.readTree(result.getResponse().getContentAsString()).path("upcoming");
        assertThat(upcoming.size()).isEqualTo(1);
        assertThat(upcoming.get(0).path("model_id").asString()).isEqualTo("deepseek-chat");
        assertThat(upcoming.get(0).path("old_price").path("input_uncached_credits_per_mtok").decimalValue()
                .doubleValue()).isEqualTo(1700.0);
        assertThat(upcoming.get(0).path("new_price").path("input_uncached_credits_per_mtok").decimalValue()
                .doubleValue()).isEqualTo(2000.0);
    }

    private void precheck(String replyId, String modelId) throws Exception {
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId
                                + "\",\"space_id\":\"spc000000002\","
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
        PriceSeed.seedFullVersion(jdbc, modelId, version, in, out, cr, cw, "0",
                Instant.parse("2026-01-01T00:00:00Z"));
    }
}
