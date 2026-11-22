package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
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

/** 每月口径报表与冲突处置（计划 T11：补验-2/3；US-PLT-16；§5.5.3 Q-5）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class MonthlyReportIT extends ItBase {

    private static final String ORG_ID = "org00000t21";
    private static final String FAKE_SECRET = "it-fake-channel-secret";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    private String ownerToken;
    private String operatorToken;
    private String month;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_order");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_organization_invitation");
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_plan");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-mr-owner@example.com", 3);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-mr-owner@example.com");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "p4-mr-op@example.com");
        month = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, seat_count, status, published_at)"
                        + " SELECT 'pv00000mr02', plan_id, 2, 200, 'CNY', 'monthly', 2000, 5,"
                        + " 'published', NOW(6) FROM business_plan_version WHERE id = (SELECT"
                        + " plan_version_id FROM business_subscription WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due'))",
                ORG_ID);
        jdbc.update(
                "UPDATE business_subscription SET period_start = NOW(6) - INTERVAL 15 DAY,"
                        + " period_end = NOW(6) + INTERVAL 15 DAY WHERE owner_type ="
                        + " 'organization' AND owner_id = ?",
                ORG_ID);
    }

    // ===== 补验-2：月度口径四列分列＋与账本/明细同源恒等＋代开不入收入＋只读 =====

    @Test
    void 月度口径四列分列_恒等一致_代开不入收入_只读() throws Exception {
        // 履约订单（升级，含 fulfillment_at 本月）
        MvcResult order = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000mr02\",\"seats\":5}"))
                .andExpect(status().isOk())
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                order.getResponse().getContentAsString(), "$.id");
        pay(orderId);
        BigDecimal revenue = jdbc.queryForObject(
                "SELECT amount FROM business_order WHERE id = ?", BigDecimal.class, orderId);
        // 过渡代开（另一组织：无订单行不入收入）
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org00000t22', '代开组织', 'x', 'active')");
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000mr0t',"
                        + " 'it-plan-mr-t', 'organization', 'published')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, bonus_credits, seat_count, status,"
                        + " published_at) VALUES ('pv00000mr0t', 'pl00000mr0t', 1, 50, 'CNY',"
                        + " 'monthly', 500, 50, 2, 'published', NOW(6))");
        mvc.perform(post("/api/v1/admin/organizations/org00000t22/subscriptions/grant")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000mr0t\"}"))
                .andExpect(status().isOk());
        // 消耗链样本：组织批次＋measured 调用（上游成本 USD 0.27×…、平台尾差）
        String memberId = jdbc.queryForObject(
                "SELECT owner_account_id FROM business_organization WHERE id = ?",
                String.class,
                ORG_ID);
        seedUsageSample(memberId);
        // 只读前置：报表查询前审计行数
        int auditBefore = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event", Integer.class);
        // 拉取月度报表
        MvcResult report = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/admin/reconcile/monthly")
                        .param("month", month)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.month").value(month))
                .andReturn();
        String body = report.getResponse().getContentAsString();
        assertThat(body).contains("order_revenue").contains("user_charged_credits")
                .contains("platform_covered_credits").contains("upstream_cost");
        assertThat((Double) com.jayway.jsonpath.JsonPath.read(body, "$.order_revenue"))
                .isEqualTo(revenue.doubleValue()); // 订单收入=履约订单额
        // 用户实扣与平台尾差：与 usage 明细同源恒等（charged=5、platform=27.25）
        assertThat((Double) com.jayway.jsonpath.JsonPath.read(body, "$.user_charged_credits"))
                .isEqualTo(5.0);
        assertThat((Double) com.jayway.jsonpath.JsonPath.read(body, "$.platform_covered_credits"))
                .isEqualTo(27.25);
        assertThat((Integer) com.jayway.jsonpath.JsonPath.read(
                        body, "$.transition_grants_excluded_from_revenue"))
                .isEqualTo(2); // first+bonus 两笔代开流水——审计可查、不入收入
        // 只读：报表查询不产生写操作（审计行数不变——整改 T09 口径延续）
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event", Integer.class))
                .isEqualTo(auditBefore);
    }

    // ===== 补验-3：payment_conflict 处置视图＋线下处置确认＋未处置不重复发放 =====

    @Test
    void 冲突视图可查_线下处置确认终态closed_审计_未处置不重复发放() throws Exception {
        // 制造冲突单：并发升级两笔仅一笔履约（履约-6 形制）
        MvcResult first = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000mr02\",\"seats\":5}"))
                .andExpect(status().isOk())
                .andReturn();
        MvcResult second = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000mr02\",\"seats\":6}"))
                .andExpect(status().isOk())
                .andReturn();
        String firstId = com.jayway.jsonpath.JsonPath.read(
                first.getResponse().getContentAsString(), "$.id");
        String secondId = com.jayway.jsonpath.JsonPath.read(
                second.getResponse().getContentAsString(), "$.id");
        pay(firstId);
        pay(secondId); // revision 撞车 → payment_conflict
        // 处置视图：订单轮询可查 paid_at/金额/原因（运营经订单面查询）
        MvcResult view = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/orders/" + secondId)
                        .header("Authorization", ItAccounts.bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("payment_conflict"))
                .andReturn();
        String viewBody = view.getResponse().getContentAsString();
        assertThat(viewBody).contains("paid_at").contains("conflict_reason").contains("revision");
        // 未处置不重复发放：重复回调不新增批次
        int lots = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'organization'",
                Integer.class);
        pay(secondId);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type ="
                                + " 'organization'",
                        Integer.class))
                .isEqualTo(lots);
        // 线下处置确认：终态 closed＋审计；非冲突单处置拒
        mvc.perform(post("/api/v1/admin/orders/" + secondId + "/conflict-resolution")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closed"));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'admin.order.conflict_resolved'",
                        Integer.class))
                .isEqualTo(1);
        mvc.perform(post("/api/v1/admin/orders/" + firstId + "/conflict-resolution")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isConflict()); // 已履约单不可处置
    }

    // ===== 装配助手 =====

    /** 消耗样本：measured 调用 raw=32.25、余额 5 → 实扣 5、平台承担 27.25；上游成本照实。 */
    private void seedUsageSample(String memberId) {
        jdbc.update(
                "INSERT INTO business_settle_batch (reply_id, account_id, device_id,"
                        + " auth_session_id, space_id, owner_type, owner_id, membership_version,"
                        + " quota_period, status, rate_version, rules_version, rules_snapshot,"
                        + " pricing_snapshot, accrued_credits, settled_credits,"
                        + " platform_covered_credits, opened_at, expires_at, last_activity_at)"
                        + " VALUES ('reply-mr1', ?, 'dev00000mr1', 'ses00000mr1', 'spc00000mr1',"
                        + " 'organization', ?, 1, ?, 'open', 1, 1, '{}', '{}', 0, 0, 0, NOW(6),"
                        + " NOW(6) + INTERVAL 2 HOUR, NOW(6))",
                memberId,
                ORG_ID,
                month);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, quota_period, channel_id,"
                        + " model_id, upstream_model_id, request_id, request_digest, retry_seq,"
                        + " status, usage_precision, input_tokens, output_tokens,"
                        + " pricing_snapshot, is_billable, accounted_at, finished_at, upstream_cost,"
                        + " upstream_currency) VALUES ('cal00000mr01', 'reply-mr1', ?,"
                        + " 'dev00000mr1', 'ses00000mr1', 'organization', ?, ?, 'chn000000mr',"
                        + " 'model-a', 'model-a', 'req-mr-1', 'digestmr01', 0, 'ended', 'measured',"
                        + " 1000, 1000, '{}', 1, NOW(6), NOW(6), 0.038, 'USD')",
                memberId,
                ORG_ID,
                month);
        jdbc.update(
                "INSERT INTO business_usage_record (id, reply_id, request_id, retry_seq, model_id,"
                        + " seq, source, `precision`, is_billable, input_tokens, output_tokens,"
                        + " non_token_items, pricing_snapshot, raw_credits, charged_credits,"
                        + " platform_covered_credits, created_at) VALUES ('usg00000mr01',"
                        + " 'reply-mr1', 'req-mr-1', 0, 'model-a', 1, 'model_call', 'measured', 1,"
                        + " 1000, 1000, '{}', '{}', 32.25, 5, 27.25, NOW(6))");
        // 组织余量 5（实扣封顶）
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, rate_snapshot) VALUES ('lot00000mr01', 'organization', ?,"
                        + " 'purchase', 5, 5, '{}')",
                ORG_ID);
    }

    private void pay(String orderId) throws Exception {
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        String amount = String.valueOf(jdbc.queryForObject(
                "SELECT amount FROM business_order WHERE id = ?", java.math.BigDecimal.class,
                orderId));
        String body = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":\"SUCCESS\","
                + "\"amount\":\"" + amount + "\"}";
        mvc.perform(post("/api/v1/payments/callback/fake")
                        .header("X-Fake-Signature", sign(body))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());
    }

    private String sign(String body) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(
                    FAKE_SECRET.getBytes(java.nio.charset.StandardCharsets.UTF_8), "HmacSHA256"));
            return java.util.HexFormat.of()
                    .formatHex(mac.doFinal(body.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
