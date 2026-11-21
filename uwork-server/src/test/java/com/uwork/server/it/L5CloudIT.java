package com.uwork.server.it;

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

/** L5 云端层（design/README §4 L5 判据）：耗尽仅已发出调用完成、零余额/成员余量拒绝直调、尾差平台承担。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class L5CloudIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    String operatorToken;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String gatewayToken;
    private String accountId;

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
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        var provisioned = GatewayProvision.registerLoginDeviceToken(mvc, jdbc, mailBox, "l5-user@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        GatewayProvision.seedPrice(jdbc, 0.1);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "l5-operator@example.com");
        GatewayProvision.seedChannel(mvc, operatorToken, upstream.baseUrl());
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    @Test
    void 耗尽时仅已发出单次调用完成后续调用为零且尾差平台承担() throws Exception {
        // 余额 10：本次调用最终应计 27.2（usage 10000/2000）→ 实扣 10、尾差 17.2
        GatewayProvision.seedLot(jdbc, "lot0000l5a01", "account", accountId, "10", false);
        upstream.setJsonBody("{\"id\":\"c\",\"choices\":[{\"message\":{\"role\":\"assistant\","
                + "\"content\":\"hi\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10000,"
                + "\"completion_tokens\":2000}}");
        GatewayProvision.precheck(mvc, accessToken, "reply-l5-1", "spc000000010");

        String first = call("req-l5-1");
        assertThat(first).contains("\"content\":\"hi\"");
        assertThat(upstream.requestCount()).isEqualTo(1);

        // 已发出的单次调用完成并计费：实扣 10、平台承担 17.2（尾差不向用户追补）
        BigDecimal settled = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = 'reply-l5-1'",
                BigDecimal.class);
        BigDecimal platform = jdbc.queryForObject(
                "SELECT platform_covered_credits FROM business_settle_batch WHERE reply_id = 'reply-l5-1'",
                BigDecimal.class);
        assertThat(settled.compareTo(new BigDecimal("10"))).isZero();
        assertThat(platform.compareTo(new BigDecimal("17.2"))).isZero();

        // 后续工具/重试/总结（同轮新调用）数为 0：全部拒绝且上游不再被触达
        callExpectStatus("reply-l5-1", "req-l5-2", 402);
        callExpectStatus("reply-l5-1", "req-l5-3", 409); // 轮已停止（第一次拒绝后停止位落库）
        assertThat(upstream.requestCount()).isEqualTo(1);

        // 充值不复活已停止旧轮：旧 reply 拒绝；新 reply 正常（下一轮）
        GatewayProvision.seedLot(jdbc, "lot0000l5b01", "account", accountId, "50", false);
        callExpectStatus("reply-l5-1", "req-l5-4", 409);
        GatewayProvision.precheck(mvc, accessToken, "reply-l5-2", "spc000000011");
        String next = call2("reply-l5-2", "req-l5-5");
        assertThat(next).contains("\"content\":\"hi\"");
        assertThat(upstream.requestCount()).isEqualTo(2);
    }

    /** T05 编解码（官方 SDK 链实测暴露 2026-11-21）：官方 OpenAI 客户端流式调用必附
     *  stream_options（include_usage 拉取用量帧）——属 OpenAI 协议字段面，网关须接受并
     *  经渠道白名单透传上游；白名单外未知字段仍显式拒绝（§6.5.3-③ 语义不变）。 */
    @Test
    void 官方SDK流式字段stream_options透传且白名单外字段仍拒绝() throws Exception {
        // 渠道映射是数据（§2.7.1）：白名单补 stream_options
        String channelId = jdbc.queryForObject("SELECT id FROM business_model_channel", String.class);
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .patch("/api/v1/admin/channels/" + channelId)
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\","
                                + "\"stream\",\"stream_options\",\"enable_thinking\",\"thinking_budget\","
                                + "\"reasoning_effort\"]}}"))
                .andExpect(status().isOk());
        upstream.setSseScript(java.util.List.of(
                "data: {\"choices\":[{\"delta\":{\"content\":\"好\"}}]}\n\n",
                "data: [DONE]\n\n"));
        GatewayProvision.seedLot(jdbc, "lot0000l5so1", "account", accountId, "50", false);
        GatewayProvision.precheck(mvc, accessToken, "reply-l5-so", "spc000000010");
        MvcResult ok = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-l5-so")
                        .header("X-UWork-Request-Id", "req-l5-so-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"stream\":true,"
                                + "\"stream_options\":{\"include_usage\":true}}"))
                .andReturn();
        if (ok.getRequest().isAsyncStarted()) {
            ok = mvc.perform(asyncDispatch(ok)).andReturn();
        }
        assertThat(ok.getResponse().getStatus()).isEqualTo(200);
        assertThat(upstream.lastRequest().body()).contains("stream_options");
        // 白名单外未知字段仍显式拒绝（§6.5.3-③ 语义不变）
        MvcResult rejected = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-l5-so")
                        .header("X-UWork-Request-Id", "req-l5-so-2")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"totally_unknown_field\":1}"))
                .andReturn();
        assertThat(rejected.getResponse().getStatus()).isEqualTo(400);
        assertThat(rejected.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("GATEWAY_PARAM_REJECTED");
    }

    @Test
    void 零余额持令牌直调网关转发上游前拒绝() throws Exception {
        // 无批次（零余额）：预检可开轮（无余额拦截在守卫），网关在转发上游前拒绝
        GatewayProvision.precheck(mvc, accessToken, "reply-l5-3", "spc000000012");
        callExpectStatus("reply-l5-3", "req-l5-6", 402);
        assertThat(upstream.requestCount()).isZero();
        Integer records = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record", Integer.class);
        assertThat(records).isZero(); // 守卫不通过：不发 admitted、不发上游
    }

    @Test
    void 成员余量耗尽同口径拒绝() throws Exception {
        // 组织主体：组织余额充足、成员月度额度用尽 → 拒绝直调
        seedOrganizationRigWithSubscription();
        String period = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits, used_credits) VALUES ('mqt0000000l5', 'org000000002',"
                        + " ?, ?, 1000, 1000)",
                accountId,
                period);
        GatewayProvision.seedLot(jdbc, "lot0000l5c01", "organization", "org000000002", "500", false);
        GatewayProvision.precheck(mvc, accessToken, "reply-l5-4", "spc000000013");
        callExpectStatus("reply-l5-4", "req-l5-7", 402);
        assertThat(upstream.requestCount()).isZero();
    }

    /** T06 守卫-5（F18 后半）：调用记录携带准入时刻 UTC 月份，不沿用轮次月份；
     * 跨月旧轮新调用结算进当前周期成员额度行。 */
    @Test
    void 跨月旧轮新调用按准入月份结算() throws Exception {
        seedOrganizationRigWithSubscription();
        String current = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        String prev = DateTimeFormatter.ofPattern("yyyy-MM")
                .format(Instant.now().atZone(ZoneOffset.UTC).minusMonths(1));
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits, used_credits) VALUES ('mqt0000000l6', 'org000000002',"
                        + " ?, ?, 1000, 0)",
                accountId,
                current);
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits, used_credits) VALUES ('mqt0000000l7', 'org000000002',"
                        + " ?, ?, 1000, 0)",
                accountId,
                prev);
        GatewayProvision.seedLot(jdbc, "lot0000l5d01", "organization", "org000000002", "500", false);
        GatewayProvision.precheck(mvc, accessToken, "reply-l5-org", "spc000000013");
        // 轮次开自上月（跨月场景种子）
        jdbc.update(
                "UPDATE business_settle_batch SET quota_period = ? WHERE reply_id = 'reply-l5-org'",
                prev);
        String body = call2("reply-l5-org", "req-l5-org-1");
        assertThat(body).contains("\"content\":\"hi\"");
        // 调用记录＝准入时刻月份（红：沿用轮次月份）
        String recordPeriod = jdbc.queryForObject(
                "SELECT quota_period FROM business_gateway_call_record WHERE request_id = 'req-l5-org-1'",
                String.class);
        assertThat(recordPeriod).isEqualTo(current);
        // 结算进当前期额度行（usage 10/5 → raw 0.0425 < 最低费 0.1 → 实扣 0.1）
        java.math.BigDecimal currentUsed = jdbc.queryForObject(
                "SELECT used_credits FROM business_organization_member_quota WHERE period = ?",
                java.math.BigDecimal.class,
                current);
        java.math.BigDecimal prevUsed = jdbc.queryForObject(
                "SELECT used_credits FROM business_organization_member_quota WHERE period = ?",
                java.math.BigDecimal.class,
                prev);
        assertThat(currentUsed.compareTo(new java.math.BigDecimal("0.1"))).isZero();
        assertThat(prevUsed.compareTo(java.math.BigDecimal.ZERO)).isZero();
    }

    /** 组织基座＋有效订阅（T06 资格规则：缺订阅预检即 ORG_ENTITLEMENT_NOT_READY）。 */
    private void seedOrganizationRigWithSubscription() {
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org000000002', 'L5 组织', ?, 'active')",
                accountId);
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES ('spc000000013', 'org000000002', '团队空间', ?)",
                accountId);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mem000000003', 'org000000002', ?,"
                        + " 'owner', 'active', 1, NOW(6))",
                accountId);
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, seat_count, status) VALUES"
                        + " ('plv00000l501', 'pl00000l501', 1, 0, 'CNY', 'monthly', 0, 2, 'published')");
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_version_id, status)"
                        + " VALUES ('sub00000l501', 'organization', 'org000000002', 'plv00000l501',"
                        + " 'active')");
    }

    private String call(String requestId) throws Exception {
        return call2("reply-l5-1", requestId);
    }

    private String call2(String replyId, String requestId) throws Exception {
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        if (result.getResponse().getStatus() != 200) {
            throw new IllegalStateException("网关调用失败："
                    + result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        }
        return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    private void callExpectStatus(String replyId, String requestId, int expected) throws Exception {
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        assertThat(result.getResponse().getStatus()).isEqualTo(expected);
    }
}
