package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.Map;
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

/** 建团首购供给（计划 T08：履约-2/7＋过渡代开收敛；§7.4.7/OrganizationProvisioning）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class OrgProvisioningIT extends ItBase {

    private static final String FAKE_SECRET = "it-fake-channel-secret";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    private String operatorToken;
    private String outsiderToken;
    private String outsiderId;
    private String orgPlanVersionId;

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
        // 组织受众在售版本（100 积分/5 席/100 元、bonus 20）
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000g801',"
                        + " 'it-plan-org-t17', 'organization', 'published')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, bonus_credits, seat_count, status,"
                        + " published_at) VALUES ('pv00000g801', 'pl00000g801', 1, 100, 'CNY',"
                        + " 'monthly', 1000, 20, 5, 'published', NOW(6))");
        orgPlanVersionId = "pv00000g801";
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "p4-g8-op@example.com");
        outsiderToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-g8-founder@example.com");
        outsiderId = accountId("p4-g8-founder@example.com");
    }

    // ===== 履约-2：建团首购回调（同事务建组织+owner+订阅+首购批次；审计两事件；席位即时）=====

    @Test
    void 建团首购回调同事务建团_审计两事件_席位即时() throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(outsiderToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000g801\","
                                + "\"organization_name\":\"首购建团组织\","
                                + "\"credit_code\":\"91330100MA2G8T001\"}"))
                .andExpect(status().isOk())
                .andExpect(mvcResult -> assertThat(mvcResult.getResponse().getContentAsString())
                        .contains("code_url"))
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        pay(orderId);
        // 建团断言：组织 active＋owner 成员关系＋订阅＋首购批次（1000＋bonus 20）
        Map<String, Object> orgRow = jdbc.queryForMap(
                "SELECT o.id, o.status, o.owner_account_id, m.role AS owner_role, m.status AS"
                        + " owner_status FROM business_organization o JOIN business_membership m"
                        + " ON m.organization_id = o.id AND m.account_id = o.owner_account_id"
                        + " WHERE o.owner_account_id = ?",
                outsiderId);
        assertThat(orgRow.get("status")).isEqualTo("active");
        assertThat(orgRow.get("owner_role")).isEqualTo("owner");
        assertThat(orgRow.get("owner_status")).isEqualTo("active");
        String orgId = String.valueOf(orgRow.get("id"));
        assertThat(jdbc.queryForObject(
                        "SELECT s.status FROM business_subscription s WHERE s.owner_type ="
                                + " 'organization' AND s.owner_id = ?",
                        String.class,
                        orgId))
                .isEqualTo("active");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        Integer.class,
                        orgId))
                .isEqualTo(2); // first 1000 ＋ bonus 20
        // 审计建团+订阅两事件（actor=发起账号）
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'organization.create' AND actor_id = ? AND metadata LIKE"
                                + " '%first_purchase%'",
                        Integer.class,
                        outsiderId))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'subscription.fulfilled' AND actor_id = ?",
                        Integer.class,
                        outsiderId))
                .isEqualTo(1);
        // 席位即时：owner 登录可见席位三数（总量 5）
        String founderToken = ItAccounts.loginEmail(mvc, "p4-g8-founder@example.com");
        mvc.perform(get("/api/v1/organizations/" + orgId)
                        .header("Authorization", ItAccounts.bearer(founderToken)))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .jsonPath("$.seats.total").value(5));
        // 重复回调回读：不重复建团不重复发批次；已履约订单不被改判（幂等缺口红验点）
        int orgCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization", Integer.class);
        pay(orderId);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization", Integer.class))
                .isEqualTo(orgCount);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        Integer.class,
                        orgId))
                .isEqualTo(2);
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_order WHERE id = ?", String.class, orderId))
                .isEqualTo("paid"); // 重复回调不改判（幂等前置；摘除后此断言红——T08 红验先行）
    }

    // ===== 履约-7：重启后回调——按持久化 purchase_context 建团（不依赖内存/客户端重传）=====

    @Test
    void 重启后回调按快照建团() throws Exception {
        // 直接 SQL 落订单（模拟下单进程已重启/无内存）：purchase_context 持久化快照
        jdbc.update(
                "INSERT INTO business_order (id, owner_type, owner_id, plan_version_id,"
                        + " out_trade_no, amount, currency, status, order_type,"
                        + " expected_subscription_revision, business_key, purchase_context)"
                        + " VALUES ('ord00000g801', 'account', ?, 'pv00000g801', 'UW20261122G801',"
                        + " 100, 'CNY', 'created', 'first', NULL, 'org-first:account:"
                        + " snapshot-01', ?)",
                outsiderId,
                "{\"purchaser_account_id\":\"" + outsiderId + "\",\"organization_id\":null,"
                        + "\"seat_count\":5,\"organization_name\":\"快照建团组织\","
                        + "\"plan_version_id\":\"pv00000g801\"}");
        pay("ord00000g801");
        Map<String, Object> orgRow = jdbc.queryForMap(
                "SELECT id, name FROM business_organization WHERE owner_account_id = ?", outsiderId);
        assertThat(orgRow.get("name")).isEqualTo("快照建团组织"); // 组织资料来自快照，非内存/重传
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_order WHERE id = 'ord00000g801'",
                        String.class))
                .isEqualTo("paid");
    }

    // ===== 过渡代开收敛（T02→T08）：同源写入＋transition 幂等键＋代开幂等回读 =====

    @Test
    void 过渡代开经Provisioning写入_transition幂等键_重复代开不重复发批() throws Exception {
        // 运营建组织（owner=outsider）
        MvcResult created = mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"过渡代开组织\",\"owner_account_id\":\"" + outsiderId
                                + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String orgId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        // 过渡代开（经收敛后的 OrganizationProvisioning 写入）
        mvc.perform(post("/api/v1/admin/organizations/" + orgId + "/subscriptions/grant")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000g801\"}"))
                .andExpect(status().isOk())
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .jsonPath("$.replayed").value(false));
        // transition 幂等键（§5.5.1 T08 登记）：first＋bonus 两键
        String subscriptionId = jdbc.queryForObject(
                "SELECT id FROM business_subscription WHERE owner_type = 'organization' AND"
                        + " owner_id = ?",
                String.class,
                orgId);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key"
                                + " = ?",
                        Integer.class,
                        "transition:" + subscriptionId + ":first"))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key"
                                + " = ?",
                        Integer.class,
                        "transition:" + subscriptionId + ":bonus"))
                .isEqualTo(1);
        // 重复代开 → 幂等回读不重复发放
        mvc.perform(post("/api/v1/admin/organizations/" + orgId + "/subscriptions/grant")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000g801\"}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .jsonPath("$.replayed").value(true));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        Integer.class,
                        orgId))
                .isEqualTo(2);
    }

    // ===== 装配助手 =====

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

    private String accountId(String email) {
        List<String> ids =
                jdbc.query(
                        "SELECT id FROM business_account WHERE primary_email = ?",
                        (rs, i) -> rs.getString(1),
                        email);
        if (ids.isEmpty()) {
            throw new IllegalStateException("账号未播种：" + email);
        }
        return ids.get(0);
    }
}
