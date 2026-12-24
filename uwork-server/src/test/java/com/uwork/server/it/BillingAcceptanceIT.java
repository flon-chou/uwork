package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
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
    @Autowired PriceModelQueryService queries;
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
        com.uwork.server.it.support.PriceSeed.clear(jdbc);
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

        // 个人轮扣 73.75（算例 1 数值：prompt_tokens 含缓存读 35000 与缓存写 5000）不影响组织批次
        upstream.setJsonBody(usageBody(50000, 8000, 35000, 5000));
        GatewayProvision.precheck(mvc, accessToken, "reply-ac-1", "sess-reply-ac-1", "spc000000040"); // 个人空间（非组织空间→个人主体）
        call("reply-ac-1", "req-ac-1");
        BigDecimal personalSettled = settledOf("reply-ac-1");
        assertThat(personalSettled.compareTo(new BigDecimal("73.75"))).isZero();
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
        com.uwork.server.it.support.PriceSeed.seedFullVersion(jdbc,
                "deepseek/deepseek-reasoner-upstream", 1, "0.21", "0.84", "0", "0", "0",
                Instant.parse("2026-01-01T00:00:00Z"));
        String channelId = jdbc.queryForObject(
                "SELECT id FROM business_model_channel", String.class);
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"upstream_model_id\":\"deepseek-reasoner-upstream\"}]}"))
                .andExpect(status().isOk());
        com.uwork.server.it.support.PriceSeed.seedChatDescriptor(
                jdbc, "deepseek/deepseek-reasoner-upstream");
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
        // 忙闲时段随原价版本冻结：覆盖当前时刻的半价带（00:00–23:59）
        com.uwork.server.it.support.PriceSeed.seedBand(jdbc, "deepseek/deepseek-chat-upstream", 1,
                "idle", "00:00", "23:59", "[]", "0.85", "2.55", "0.085", "1");
        upstream.setJsonBody(usageBody(20000, 3000, 0, 0));
        GatewayProvision.precheck(mvc, accessToken, "reply-ac-4", "sess-reply-ac-4", "spc000000033");
        call("reply-ac-4", "req-ac-5");
        // 命中带：raw = 20000×850/1000000 + 3000×2550/1000000 = 17 + 7.65 = 24.65；未命中基准＝49.3（Task 1 单测跨零点两段）
        assertThat(settledOf("reply-ac-4").compareTo(new BigDecimal("24.65"))).isZero();

        // 移除时段（新原价版本不再有时段；旧轮快照不变）新预检轮按基准价
        jdbc.update("DELETE FROM business_provider_price_time_band WHERE model_id = 'deepseek/deepseek-chat-upstream'");
        GatewayProvision.precheck(mvc, accessToken, "reply-ac-5", "sess-reply-ac-5", "spc000000034");
        upstream.setJsonBody(usageBody(20000, 3000, 0, 0));
        call("reply-ac-5", "req-ac-6");
        assertThat(settledOf("reply-ac-5").compareTo(new BigDecimal("49.3"))).isZero();
    }

    @Test
    void REQ_BILLING_11服务端复验_重叠发布拦截与当前时段估价() throws Exception {
        // 重叠时段发布被拦（原价版本录入校验）
        mvc.perform(post("/api/v1/admin/provider-prices")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model_id\":\"deepseek/deepseek-chat-upstream\",\"currency\":\"USD\","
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
        // 预检按当前时段估价：命中 00:00–08:00 半价
        com.uwork.server.it.support.PriceSeed.seedBand(jdbc, "deepseek/deepseek-chat-upstream", 1,
                "idle", "00:00", "08:00", "[]", "0.85", "2.55", "0.085", "1");
        Instant nowInstant = Instant.now();
        var effective = queries.effectiveAt("deepseek/deepseek-chat-upstream", nowInstant).orElseThrow();
        var resolved = PriceModelCalculator.resolveProviderPrices(
                effective.providerPrice(), effective.tiers(), effective.timeBands(), 1000,
                nowInstant, false);
        // 忙闲时段统一按北京时间（UTC+8）匹配
        java.time.LocalTime now = java.time.LocalTime.now(ZoneOffset.ofHours(8));
        boolean inBand = !now.isBefore(java.time.LocalTime.of(0, 0)) && now.isBefore(java.time.LocalTime.of(8, 0));
        BigDecimal input = PriceModelCalculator.platformFromResolved(resolved.inputUncached(),
                effective.platformPrice().exchangeRatio(), effective.platformPrice().coefficient());
        assertThat(input.doubleValue()).isEqualTo(inBand ? 850.0 : 1700.0);
    }

    @Test
    void 双告警态阻止预检与网关上游请求() throws Exception {
        addModelToChannel("readiness-incomplete");
        addModelToChannel("readiness-nocoeff");
        GatewayProvision.seedOverlay(jdbc, "deepseek/readiness-incomplete");
        GatewayProvision.seedOverlay(jdbc, "deepseek/readiness-nocoeff");
        com.uwork.server.it.support.PriceSeed.seedChatDescriptor(jdbc, "deepseek/readiness-incomplete");
        com.uwork.server.it.support.PriceSeed.seedChatDescriptor(jdbc, "deepseek/readiness-nocoeff");
        // missing_coefficient：仅供应商原价版本、未发布平台价版本（系数未填）
        com.uwork.server.it.support.PriceSeed.seedProviderAllPriced(jdbc, "deepseek/readiness-nocoeff", 1,
                "USD", "每百万tokens", "1.7", "5.1", "0.17", "2.0", null);
        // price_incomplete：原价维度 cache_write 未提供待补齐，即使有平台价版本也不可用
        com.uwork.server.it.support.PriceSeed.seedProviderVersion(jdbc, "deepseek/readiness-incomplete", 1,
                "USD", "每百万tokens", "priced", "1.7", "priced", "0.17", "missing", null,
                "priced", "5.1", null);
        com.uwork.server.it.support.PriceSeed.seedModelVersion(jdbc, "deepseek/readiness-incomplete", 1,
                "1", "1000", "1.7", "0.17", "2.0", "5.1", null, "0.1",
                Instant.parse("2026-01-01T00:00:00Z"), null);
        for (String model : java.util.List.of("deepseek/readiness-nocoeff", "deepseek/readiness-incomplete")) {
            MvcResult precheck = mvc.perform(post("/api/v1/billing/rounds")
                            .header("Authorization", "Bearer " + accessToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"reply_id\":\"reply-nr-"
                                    + model.substring(model.indexOf('/') + 1)
                                    + "\",\"session_id\":\"sess-nr\",\"space_id\":\"spc000000040\","
                                    + "\"model_id\":\"" + model + "\"}"))
                    .andReturn();
            assertThat(precheck.getResponse().getStatus()).isEqualTo(409);
            assertThat(precheck.getResponse().getContentAsString(StandardCharsets.UTF_8))
                    .contains("MODEL_NOT_READY");

            MvcResult gateway = mvc.perform(post(URL)
                            .header("Authorization", "Bearer " + gatewayToken)
                            .header("X-UWork-Reply-Id", "reply-nr-gw")
                            .header("X-UWork-Request-Id", "req-nr-gw-" + model.substring(model.indexOf('/') + 1))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"model\":\"" + model + "\",\"messages\":[{\"role\":\"user\","
                                    + "\"content\":\"hi\"}]}"))
                    .andReturn();
            assertThat(gateway.getResponse().getStatus()).isEqualTo(404);
            assertThat(gateway.getResponse().getContentAsString(StandardCharsets.UTF_8))
                    .contains("GATEWAY_MODEL_NOT_FOUND");
        }
        assertThat(upstream.requestCount()).isZero();
    }

    @Test
    void 思考模式输出价端到端按全部输出计费() throws Exception {
        jdbc.update("UPDATE business_provider_price_version SET thinking_output_price = 10"
                + " WHERE model_id = 'deepseek/deepseek-chat-upstream' AND rate_version = 1");
        jdbc.update("UPDATE business_model_price_version SET thinking_output_credits_per_mtok = 10000"
                + " WHERE model_id = 'deepseek/deepseek-chat-upstream' AND rate_version = 1");
        GatewayProvision.seedLot(jdbc, "lotthink0001", "account", accountId, "100", true);
        upstream.setJsonBody(usageBodyWithReasoning(1000, 2000, 0, 0, 500));
        GatewayProvision.precheck(mvc, accessToken, "reply-think-1", "sess-reply-think-1", "spc000000040");
        call("reply-think-1", "req-think-1");

        var usage = jdbc.queryForMap(
                "SELECT raw_credits FROM business_usage_record WHERE request_id = 'req-think-1'");
        // 输入 1000×1700/1000000=1.7 + 输出 2000×10000/1000000=20（模式价适用全部输出）=21.7
        assertThat(new BigDecimal(String.valueOf(usage.get("raw_credits")))).isEqualByComparingTo("21.7");
        Long reasoningTokens = jdbc.queryForObject(
                "SELECT reasoning_tokens FROM business_gateway_call_record WHERE request_id = 'req-think-1'",
                Long.class);
        assertThat(reasoningTokens).isEqualTo(500L);
    }

    private void addModelToChannel(String upstreamModelId) throws Exception {
        String channelId = jdbc.queryForObject(
                "SELECT id FROM business_model_channel", String.class);
        mvc.perform(post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"upstream_model_id\":\"" + upstreamModelId + "\"}]}"))
                .andExpect(status().isOk());
        com.uwork.server.it.support.PriceSeed.seedChatDescriptor(jdbc, "deepseek/" + upstreamModelId);
    }

    private static String usageBodyWithReasoning(
            long input, long output, long cacheRead, long cacheWrite, long reasoning) {
        return "{\"id\":\"c\",\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"hi\"},"
                + "\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":" + input
                + ",\"completion_tokens\":" + output + ",\"prompt_tokens_details\":{\"cached_tokens\":"
                + cacheRead + "},\"completion_tokens_details\":{\"reasoning_tokens\":" + reasoning
                + ",\"cached_creation_tokens\":" + cacheWrite + "}}}";
    }

    /** T07 账务-5：多模型轮最低费取已确认参与集的最高最低费，且以轮内已确认应计为基线——
     * B(min 10) 先结算后 A(min 1, raw 27.2) 结算：总应计 27.2（红：按 A 自身最低费重算 → 36.2）。 */
    @Test
    void 账务5_多模型最低费按已确认应计累计不重复收取() throws Exception {
        jdbc.update("UPDATE business_model_price_version SET min_charge_credits = 1"
                + " WHERE model_id = 'deepseek/deepseek-chat-upstream' AND rate_version = 1");
        com.uwork.server.it.support.PriceSeed.seedFullVersion(jdbc,
                "deepseek/deepseek-reasoner-upstream", 1, "0.21", "0.84", "0", "0", "10",
                Instant.parse("2026-01-01T00:00:00Z"));
        String channelId = jdbc.queryForObject("SELECT id FROM business_model_channel", String.class);
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"upstream_model_id\":\"deepseek-reasoner-upstream\"}]}"))
                .andExpect(status().isOk());
        com.uwork.server.it.support.PriceSeed.seedChatDescriptor(
                jdbc, "deepseek/deepseek-reasoner-upstream");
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
