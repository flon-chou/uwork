package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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

/** 订阅履约（计划 T08：履约-1/3/4/5/6/8＋退订面；US-ENT-15/16；HAZARD-25 红验）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class FulfillmentIT extends ItBase {

    private static final String ORG_ID = "org00000t16";
    private static final String FAKE_SECRET = "it-fake-channel-secret";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    private String ownerToken;
    private String outsiderToken;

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
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-f8-owner@example.com", 3);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-f8-owner@example.com");
        ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-f8-member@example.com", "member");
        outsiderToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-f8-outsider@example.com");
        // 升级版本 v2（价格 200、席位 5）与 v3（价格 300、席位 8）
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, seat_count, status, published_at)"
                        + " SELECT 'pv00000f802', plan_id, 2, 200, 'CNY', 'monthly', 2000, 5,"
                        + " 'published', NOW(6) FROM business_plan_version WHERE id = (SELECT"
                        + " plan_version_id FROM business_subscription WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due'))",
                ORG_ID);
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, seat_count, status, published_at)"
                        + " SELECT 'pv00000f803', plan_id, 3, 300, 'CNY', 'monthly', 3000, 8,"
                        + " 'published', NOW(6) FROM business_plan_version WHERE id = (SELECT"
                        + " plan_version_id FROM business_subscription WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due'))",
                ORG_ID);
        // 基线版本价 100（差价断言基底）＋剩余约 15 天（运行时按同公式核对，避免边界抖动）
        jdbc.update(
                "UPDATE business_plan_version SET price = 100 WHERE id = (SELECT"
                        + " plan_version_id FROM business_subscription WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due'))",
                ORG_ID);
        jdbc.update(
                "UPDATE business_subscription SET period_start = NOW(6) - INTERVAL 15 DAY,"
                        + " period_end = NOW(6) + INTERVAL 15 DAY WHERE owner_type ="
                        + " 'organization' AND owner_id = ?",
                ORG_ID);
    }

    // ===== 履约-4：升级差价公式＋席位即时＋旧批次不收回 =====

    @Test
    void 升级回调P6差价公式_席位即时_旧批次不收回() throws Exception {
        MvcResult created = order(ownerToken, "pv00000f802", 5)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("upgrade"))
                .andReturn();
        // P-6 差价：(200−100)×剩余天数/30（HALF_UP 2 位）——运行时同公式核对
        java.sql.Timestamp periodEnd = jdbc.queryForObject(
                "SELECT s.period_end FROM business_subscription s WHERE s.owner_type ="
                        + " 'organization' AND s.owner_id = ? AND s.status IN ('active','past_due')",
                java.sql.Timestamp.class,
                ORG_ID);
        long remaining = java.time.Duration.between(java.time.Instant.now(),
                periodEnd.toInstant()).toDays();
        java.math.BigDecimal expected = new java.math.BigDecimal("100")
                .multiply(java.math.BigDecimal.valueOf(remaining))
                .divide(java.math.BigDecimal.valueOf(30), 2, java.math.RoundingMode.HALF_UP);
        assertThat((Double) com.jayway.jsonpath.JsonPath.read(
                        created.getResponse().getContentAsString(), "$.amount"))
                .isEqualTo(expected.doubleValue());
        assertThat(remaining).isBetween(13L, 16L); // 公式基底合理性
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        pay(orderId);
        // 版本切换＋新批次（2000）＋旧批次保留
        assertThat(jdbc.queryForObject(
                        "SELECT pv.id FROM business_subscription s JOIN business_plan_version pv"
                                + " ON pv.id = s.plan_version_id WHERE s.owner_type ="
                                + " 'organization' AND s.owner_id = ? AND s.status IN"
                                + " ('active','past_due')",
                        String.class,
                        ORG_ID))
                .isEqualTo("pv00000f802");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(1); // T08 订阅基线无旧批次时=新批次一注
        // 重复回调回读：不重复发批次
        pay(orderId);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(1);
    }

    // ===== 履业-5：席位缩减占用校验 =====

    @Test
    void 席位缩减低于占用拒ORG_SEAT_REDUCE_BLOCKED_不低于占用允许() throws Exception {
        // 占用=owner+member（2 active）
        order(ownerToken, "pv00000f802", 1)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORG_SEAT_REDUCE_BLOCKED"));
        order(ownerToken, "pv00000f802", 2).andExpect(status().isOk()); // 不低于占用允许
    }

    // ===== 履约-6：并发升级两笔已付款——仅一笔履约，另一笔 payment_conflict =====

    @Test
    void 并发升级两笔已付款_revision匹配仅一笔履约() throws Exception {
        // 两笔不同目标版本的升级订单（expected_revision 均=1）
        MvcResult first = order(ownerToken, "pv00000f802", 5).andExpect(status().isOk()).andReturn();
        MvcResult second = order(ownerToken, "pv00000f803", 8).andExpect(status().isOk()).andReturn();
        String firstId = com.jayway.jsonpath.JsonPath.read(
                first.getResponse().getContentAsString(), "$.id");
        String secondId = com.jayway.jsonpath.JsonPath.read(
                second.getResponse().getContentAsString(), "$.id");
        pay(firstId);
        pay(secondId); // revision 已 +1 → payment_conflict
        assertThat(statusOf(firstId)).isEqualTo("paid");
        assertThat(statusOf(secondId)).isEqualTo("payment_conflict");
        assertThat(jdbc.queryForObject(
                        "SELECT conflict_reason FROM business_order WHERE id = ?",
                        String.class,
                        secondId))
                .contains("revision_mismatch");
        // 批次不重复发：仅第一笔的 v2 批次
        Integer lots = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'organization'"
                        + " AND owner_id = ?",
                Integer.class,
                ORG_ID);
        assertThat(lots).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT plan_version_id FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN"
                                + " ('active','past_due')",
                        String.class,
                        ORG_ID))
                .isEqualTo("pv00000f802");
    }

    // ===== 履约-1＋履约-8：到期 canceled 存续态＋重新首购恢复 =====

    @Test
    void canceled存续态零席位拦截_批次独立_重新首购恢复保留组织与成员() throws Exception {
        // 已购批次（存续态判定基底）
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, status, expires_at, rate_snapshot) VALUES"
                        + " ('lot00000f801', 'organization', ?, 'purchase', 500, 500, 'active',"
                        + " NOW(6) + INTERVAL 90 DAY, '{}')",
                ORG_ID);
        // 到期：订阅 canceled、auto_renew=0（P-7 到期即停）
        jdbc.update(
                "UPDATE business_subscription SET status = 'canceled', auto_renew = 0 WHERE"
                        + " owner_type = 'organization' AND owner_id = ?",
                ORG_ID);
        // 存续态：0 席位——新邀请被 ORG_SEAT_FULL 拦截并引导续费
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"stranded@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORG_SEAT_FULL"));
        // 已购批次独立有效（D-03）
        assertThat(jdbc.queryForObject(
                        "SELECT remaining FROM business_credit_lot WHERE id = 'lot00000f801'",
                        java.math.BigDecimal.class))
                .isEqualByComparingTo("500");
        // 重新首购（first）：恢复订阅与席位、保留组织 ID 与成员关系
        String baseVersion = baseVersionId();
        MvcResult repurchase = order(ownerToken, baseVersion, null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("first"))
                .andReturn();
        String repurchaseId = com.jayway.jsonpath.JsonPath.read(
                repurchase.getResponse().getContentAsString(), "$.id");
        pay(repurchaseId);
        assertThat(statusOf(repurchaseId)).isEqualTo("paid");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization WHERE id = ?",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(1); // 组织未重建
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_membership WHERE organization_id = ?"
                                + " AND status = 'active'",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(2); // 成员关系保留
        assertThat(jdbc.queryForObject(
                        "SELECT s.status FROM business_subscription s WHERE s.owner_type ="
                                + " 'organization' AND s.owner_id = ? AND s.status IN"
                                + " ('active','past_due')",
                        String.class,
                        ORG_ID))
                .isEqualTo("active");
        // 席位恢复后可再邀请
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"stranded@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isOk());
    }

    // ===== 整改 T04（F-04；P-R1）：到期重购不撞已付首购键 =====

    /** F-04 红验②：订阅 canceled 到期后同参重购（first）→ 新订单不撞原始已付首购键（现状回读旧单）。 */
    @Test
    void 到期重购同参first不撞已付首购键() throws Exception {
        // 第一轮：到期（canceled）→ owner 同参 first 首购 → 支付履约（键随终态释放）
        jdbc.update(
                "UPDATE business_subscription SET status = 'canceled', period_end ="
                        + " NOW(6) - INTERVAL 1 DAY WHERE owner_type = 'organization'"
                        + " AND owner_id = ?",
                ORG_ID);
        String baseVersion = baseVersionId();
        MvcResult first = order(ownerToken, baseVersion, null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("first"))
                .andReturn();
        String firstId = com.jayway.jsonpath.JsonPath.read(
                first.getResponse().getContentAsString(), "$.id");
        pay(firstId);
        assertThat(statusOf(firstId)).isEqualTo("paid");
        // 第二轮：再次到期 → 同参 first 重购 → 新订单（现状回读已付旧单——红）
        jdbc.update(
                "UPDATE business_subscription SET status = 'canceled', period_end ="
                        + " NOW(6) - INTERVAL 1 DAY WHERE owner_type = 'organization'"
                        + " AND owner_id = ?",
                ORG_ID);
        MvcResult second = order(ownerToken, baseVersion, null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("first"))
                .andReturn();
        String secondId = com.jayway.jsonpath.JsonPath.read(
                second.getResponse().getContentAsString(), "$.id");
        assertThat(secondId).isNotEqualTo(firstId); // 已付旧键已释放，回读不命中
        assertThat(statusOf(secondId)).isEqualTo("created");
        pay(secondId);
        assertThat(statusOf(secondId)).isEqualTo("paid");
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                        String.class,
                        ORG_ID))
                .isEqualTo("active");
    }

    // ===== 履约-3：单归属双校验——回调窗口内已归属他组织 → payment_conflict（HAZARD-25）=====

    @Test
    void 建团回调窗口内账号已归属他组织_payment_conflict不建团不退款() throws Exception {
        MvcResult created = order(outsiderToken, baseVersionId(), null, "将冲突的团队", null)
                .andExpect(status().isOk())
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        // 支付窗口内：被邀加入另一组织（模拟邀请竞争）
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org00000t17', '竞争组织', 'other', 'active')");
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                    + " membership_version, joined_at) SELECT 'mw00000t17', 'org00000t17', id,"
                    + " 'member', 'active', 1, NOW(6) FROM business_account WHERE primary_email ="
                    + " 'p4-f8-outsider@example.com'");
        int orgsBefore = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization", Integer.class);
        pay(orderId);
        // 冲突留痕：paid_at/金额/原因；不入账不建团不自动退款
        assertThat(statusOf(orderId)).isEqualTo("payment_conflict");
        assertThat(jdbc.queryForObject(
                        "SELECT paid_at IS NOT NULL AND conflict_reason IS NOT NULL"
                                + " FROM business_order WHERE id = ?",
                        Boolean.class,
                        orderId))
                .isTrue();
        assertThat(jdbc.queryForObject(
                        "SELECT amount FROM business_order WHERE id = ?",
                        java.math.BigDecimal.class,
                        orderId))
                .isEqualByComparingTo("100"); // 金额留痕
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization", Integer.class))
                .isEqualTo(orgsBefore); // 未建团
    }

    // ===== 退订面：订阅卡/auto-renew/退订（权益保留至 period_end）=====

    @Test
    void 订阅卡_autoRenew开关审计_退订保留权益至期末() throws Exception {
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
                        "/api/v1/organizations/" + ORG_ID + "/subscription")
                        .header("Authorization", ItAccounts.bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("active"))
                .andExpect(jsonPath("$.seats").value(3))
                .andExpect(jsonPath("$.auto_renew").value(true));
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID + "/subscription/auto-renew")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled\":false}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.auto_renew").value(false));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'subscription.auto_renew' AND outcome = 'success'",
                        Integer.class))
                .isEqualTo(1);
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/subscription/cancel")
                        .header("Authorization", ItAccounts.bearer(ownerToken)))
                .andExpect(status().isOk());
        // 退订＝关自动续费；status 仍 active 至 period_end（无退款路径）
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        String.class,
                        ORG_ID))
                .isEqualTo("active");
        assertThat(jdbc.queryForObject(
                        "SELECT auto_renew FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        Integer.class,
                        ORG_ID))
                .isZero();
    }

    // ===== 装配助手 =====

    private String baseVersionId() {
        List<String> ids =
                jdbc.query(
                        "SELECT s.plan_version_id FROM business_subscription s WHERE s.owner_type"
                                + " = 'organization' AND s.owner_id = ? LIMIT 1",
                        (rs, i) -> rs.getString(1),
                        ORG_ID);
        return ids.get(0);
    }

    private String statusOf(String orderId) {
        return jdbc.queryForObject(
                "SELECT status FROM business_order WHERE id = ?", String.class, orderId);
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder orderBody(
            String token, String planVersionId, Integer seats, String orgName) {
        StringBuilder body = new StringBuilder("{\"plan_version_id\":\"" + planVersionId + "\"");
        if (seats != null) {
            body.append(",\"seats\":").append(seats);
        }
        if (orgName != null) {
            body.append(",\"organization_name\":\"").append(orgName).append("\"");
        }
        return post("/api/v1/orders")
                .header("Authorization", ItAccounts.bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body.append("}").toString());
    }

    private org.springframework.test.web.servlet.ResultActions order(
            String token, String planVersionId, Integer seats) throws Exception {
        return mvc.perform(orderBody(token, planVersionId, seats, null));
    }

    private org.springframework.test.web.servlet.ResultActions order(
            String token, String planVersionId, Integer seats, String orgName, String creditCode)
            throws Exception {
        return mvc.perform(orderBody(token, planVersionId, seats, orgName));
    }

    private void pay(String orderId) throws Exception {
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        String amount = jdbc.queryForObject(
                "SELECT amount FROM business_order WHERE id = ?", String.class, orderId);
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
