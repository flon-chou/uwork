package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.pricing.service.PriceAdminService;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import org.junit.jupiter.api.AfterEach;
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

/** §5.11 验收自动化（Q-3 子集）：REQ-BILLING-05、REQ-BILLING-11 服务端复验、算例 1/2/4 归集。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class BillingAcceptanceIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired com.uwork.server.commerce.pricing.service.PriceAdminService priceAdmin;
    String operatorToken;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String gatewayToken;
    private String accountId;
    private String orgId = "org000000004";
    private String orgAccountId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_organization_policy");
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_model_time_band");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        var provisioned = GatewayProvision.registerLoginDeviceToken(mvc, jdbc, mailBox, "acceptance@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        GatewayProvision.seedPrice(jdbc, 0.1);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "billing-op@example.com");
        GatewayProvision.seedChannel(mvc, jdbc, operatorToken, upstream.baseUrl());
        seedOrganization();
        orgAccountId = accountId; // 组织 owner 即本人
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    @Test
    void REQ_BILLING_05_个人组织互不侵占_独立阻断_充值不补扣_平台承担不混流水() throws Exception {
        // 个人与组织各有批次：互不侵占
        GatewayProvision.seedLot(jdbc, "lot0000ac01a", "account", accountId, "200", true);
        GatewayProvision.seedLot(jdbc, "lot0000ac01b", "organization", orgId, "300", true);

        // 个人轮扣 82.25（算例 1 数值）不影响组织批次
        upstream.setJsonBody(usageBody(50000, 8000, 35000, 5000));
        GatewayProvision.precheck(mvc, accessToken, "reply-ac-1", "sess-reply-ac-1", "spc000000040"); // 个人空间（非组织空间→个人主体）
        call("reply-ac-1", "req-ac-1");
        BigDecimal personalSettled = settledOf("reply-ac-1");
        assertThat(personalSettled.compareTo(new BigDecimal("82.25"))).isZero();
        BigDecimal orgRemaining = jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot WHERE owner_type = 'organization'",
                BigDecimal.class);
        assertThat(orgRemaining.compareTo(new BigDecimal("300"))).isZero();

        // 成员额度独立阻断：额度置尽后组织余额仍充足 → QUOTA_EXCEEDED
        jdbc.update(
                "UPDATE business_organization_member_quota SET used_credits = quota_credits");
        GatewayProvision.precheck(mvc, accessToken, "reply-ac-2", "sess-reply-ac-2", "spc000000030");
        MvcResult denied = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ac-2")
                        .header("X-UWork-Request-Id", "req-ac-2")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\",\"content\":\"x\"}]}"))
                .andReturn();
        if (denied.getRequest().isAsyncStarted()) {
            denied = mvc.perform(asyncDispatch(denied)).andReturn();
        }
        assertThat(denied.getResponse().getStatus()).isEqualTo(402);
        assertThat(denied.getResponse().getContentAsString()).contains("BILLING_QUOTA_EXCEEDED");

        // 充值不补扣：补批次后已结算金额不变
        GatewayProvision.seedLot(jdbc, "lot0000ac01c", "account", accountId, "1000", true);
        assertThat(settledOf("reply-ac-1")).isEqualByComparingTo(personalSettled);

        // 平台承担不混用户流水：Σ|consume delta|＝settled（尾差不产生用户流水）
        BigDecimal userLedgerSum = jdbc.queryForObject(
                "SELECT COALESCE(SUM(-delta), 0) FROM business_credit_ledger_entry"
                        + " WHERE entry_type = 'consume' AND ref_id = 'req-ac-1'",
                BigDecimal.class);
        assertThat(userLedgerSum.compareTo(personalSettled)).isZero();
    }

    @Test
    void 算例2归集_同轮两调用累计差额() throws Exception {
        // 模型 C 轻量示例价（§5.10.2）：0.21/0.84
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000ac02', 'deepseek/deepseek-reasoner-upstream', 'deepseek', 0, 1,"
                        + " 0.21, 0.84, 0, 0, 0, '2026-01-01 00:00:00')");
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr00000ac02', 'deepseek', 'deepseek/deepseek-reasoner-upstream', 'USD',"
                        + " 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)");
        String channelId = jdbc.queryForObject(
                "SELECT id FROM business_model_channel", String.class);
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"upstream_model_id\":\"deepseek-reasoner-upstream\"}]}"))
                .andExpect(status().isOk());
        GatewayProvision.seedOverlay(jdbc, "deepseek/deepseek-reasoner-upstream");
        GatewayProvision.seedLot(jdbc, "lot0000ac02a", "account", accountId, "50", true);
        upstream.setJsonBody(usageBody(12000, 600, 0, 0));
        precheckModel("reply-ac-3", "spc000000032", "deepseek/deepseek-reasoner-upstream");
        callModel("reply-ac-3", "req-ac-3", "deepseek/deepseek-reasoner-upstream");
        upstream.setJsonBody(usageBody(13000, 900, 0, 0));
        callModel("reply-ac-3", "req-ac-4", "deepseek/deepseek-reasoner-upstream");
        // cost = ceil4(2.52 + 0.504 + 2.73 + 0.756) = ceil4(6.51) = 6.51（§5.10.2，非 token 项在单测归集）
        assertThat(settledOf("reply-ac-3").compareTo(new BigDecimal("6.51"))).isZero();
    }

    @Test
    void 算例4归集_分时命中半价同一轮独立计价() throws Exception {
        GatewayProvision.seedLot(jdbc, "lot0000ac04a", "account", accountId, "200", true);
        // 当前时段 00:00–24:00 属 00:00–08:00？直接发布覆盖当前时刻的半价带（band_start 00:00 band_end 23:59）
        jdbc.update(
                "INSERT INTO business_model_time_band (id, model_id, band_start, band_end, weekdays,"
                        + " pricing_mode, multiplier, rate_version, effective_from, status)"
                        + " VALUES ('tbd0000ac04', 'deepseek/deepseek-chat-upstream', '00:00', '23:59', '[]', 'multiplier', 0.5,"
                        + " 1, '2026-01-01 00:00:00', 'active')");
        upstream.setJsonBody(usageBody(20000, 3000, 0, 0));
        GatewayProvision.precheck(mvc, accessToken, "reply-ac-4", "sess-reply-ac-4", "spc000000033");
        call("reply-ac-4", "req-ac-5");
        // 命中带：raw = 20×0.85 + 3×2.55 = 17 + 7.65 = 24.65；未命中基准＝49.3（Task 1 单测跨零点两段）
        assertThat(settledOf("reply-ac-4").compareTo(new BigDecimal("24.65"))).isZero();

        // 退休带后（服务端把 status 置 retired 模拟时段外）新调用按基准价
        jdbc.update(
                "UPDATE business_model_time_band SET status = 'retired' WHERE id = 'tbd0000ac04'");
        GatewayProvision.precheck(mvc, accessToken, "reply-ac-5", "sess-reply-ac-5", "spc000000034");
        upstream.setJsonBody(usageBody(20000, 3000, 0, 0));
        call("reply-ac-5", "req-ac-6");
        assertThat(settledOf("reply-ac-5").compareTo(new BigDecimal("49.3"))).isZero();
    }

    @Test
    void REQ_BILLING_11服务端复验_重叠发布拦截与当前时段估价() throws Exception {
        // 重叠发布被拦（红验复验）
        mvc.perform(post("/api/v1/admin/time-bands")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/deepseek-chat-upstream\",\"band_start\":\"00:00\","
                                + "\"band_end\":\"08:00\",\"weekdays\":[],\"pricing_mode\":\"multiplier\","
                                + "\"multiplier\":0.5,\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/time-bands")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/deepseek-chat-upstream\",\"band_start\":\"02:00\","
                                + "\"band_end\":\"06:00\",\"weekdays\":[],\"pricing_mode\":\"multiplier\","
                                + "\"multiplier\":0.3,\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isBadRequest());
        // 预检按当前时段估价：命中 00:00–08:00 半价
        var prices = priceAdmin.currentPrices("deepseek/deepseek-chat-upstream", Instant.now());
        java.time.LocalTime now = java.time.LocalTime.now(ZoneOffset.UTC);
        boolean inBand = !now.isBefore(java.time.LocalTime.of(0, 0)) && now.isBefore(java.time.LocalTime.of(8, 0));
        assertThat(prices.inputPerKtok().doubleValue())
                .isEqualTo(inBand ? 0.85 : 1.7);
    }

    /** T07 账务-5：多模型轮最低费取已确认参与集的最高最低费，且以轮内已确认应计为基线——
     * B(min 10) 先结算后 A(min 1, raw 27.2) 结算：总应计 27.2（红：按 A 自身最低费重算 → 36.2）。 */
    @Test
    void 账务5_多模型最低费按已确认应计累计不重复收取() throws Exception {
        jdbc.update("UPDATE business_model_price SET min_charge_credits = 1 WHERE model_id = 'deepseek/deepseek-chat-upstream'");
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000ac05', 'deepseek/deepseek-reasoner-upstream', 'deepseek', 0, 1,"
                        + " 0.21, 0.84, 0, 0, 10, '2026-01-01 00:00:00')");
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr00000ac05', 'deepseek', 'deepseek/deepseek-reasoner-upstream', 'USD',"
                        + " 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)");
        String channelId = jdbc.queryForObject("SELECT id FROM business_model_channel", String.class);
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"upstream_model_id\":\"deepseek-reasoner-upstream\"}]}"))
                .andExpect(status().isOk());
        GatewayProvision.seedOverlay(jdbc, "deepseek/deepseek-reasoner-upstream");
        GatewayProvision.seedLot(jdbc, "lot0000ac05a", "account", accountId, "1000", true);
        // 先 B：raw 0.0063 → 轮最低费 10
        upstream.setJsonBody(usageBody(10, 5, 0, 0));
        precheckModel("reply-ac-6", "spc000000036", "deepseek/deepseek-reasoner-upstream");
        callModel("reply-ac-6", "req-ac-b1", "deepseek/deepseek-reasoner-upstream");
        assertThat(settledOf("reply-ac-6").compareTo(new BigDecimal("10"))).isZero();
        // 后 A：raw 27.2 → Σraw 27.2063 → 总应计 ceil4 = 27.2063（增量 17.2063，最低费不按 A 自身 1 重算）
        upstream.setJsonBody(usageBody(10000, 2000, 0, 0));
        callModel("reply-ac-6", "req-ac-a1", "deepseek/deepseek-chat-upstream");
        assertThat(settledOf("reply-ac-6").compareTo(new BigDecimal("27.2063"))).isZero();
    }

    private void precheckModel(String replyId, String spaceId, String model) throws Exception {
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + spaceId
                                + "\",\"model_id\":\"" + model + "\"}"))
                .andExpect(status().isOk());
    }

    private void callModel(String replyId, String requestId, String model) throws Exception {
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + model + "\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        if (result.getResponse().getStatus() != 200) {
            throw new IllegalStateException("网关调用失败："
                    + result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        }
    }

    private BigDecimal settledOf(String replyId) {
        return jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = ?",
                BigDecimal.class,
                replyId);
    }

    private static String usageBody(long input, long output, long cacheRead, long cacheWrite) {
        return "{\"id\":\"c\",\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"hi\"},"
                + "\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":" + input
                + ",\"completion_tokens\":" + output + ",\"prompt_tokens_details\":{\"cached_tokens\":"
                + cacheRead + "},\"completion_tokens_details\":{\"reasoning_tokens\":0,"
                + "\"cached_creation_tokens\":" + cacheWrite + "}}}";
    }

    private void call(String replyId, String requestId) throws Exception {
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        if (result.getResponse().getStatus() != 200) {
            throw new IllegalStateException("网关调用失败："
                    + result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        }
    }

    private void seedOrganization() {
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " (?, '验收组织', ?, 'active')",
                orgId,
                accountId);
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES ('spc000000030', ?, '主空间', ?)",
                orgId,
                accountId);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mem00000ac04', ?, ?, 'owner',"
                        + " 'active', 1, NOW(6))",
                orgId,
                accountId);
        // T06 组织资格规则：预检须有有效订阅（缺订阅即 ORG_ENTITLEMENT_NOT_READY）
        ItPlans.insertPlan(jdbc, "pl0000ac041", "organization", java.math.BigDecimal.ZERO,
                "monthly", java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO, null, 2,
                "active");
        ItPlans.insertSubscription(jdbc, "sub0000ac041", "organization", orgId,
                ItPlans.insertSnapshot(jdbc, "ps0000ac041", "pl0000ac041"));
        String period = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        // 成员额度充足（额度耗尽阻断判据在用例内运行时置尽——quota 唯一键按组织+成员+月）
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits) VALUES ('mqt0000ac04a', ?, ?, ?, 10000)",
                orgId,
                accountId,
                period);
    }
}
