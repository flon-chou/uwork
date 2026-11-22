package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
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

/** 订单与支付下单半边（计划 T07：订单-1/3/4/5；US-ENT-16/OQ-07；§5.12/§7.4.7）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class OrderIT extends ItBase {

    private static final String ORG_ID = "org00000t14";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    private String ownerToken;
    private String adminToken;
    private String memberToken;
    private String outsiderToken;
    private String upgradeVersionId;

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
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-o-owner@example.com", 3);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-o-owner@example.com");
        adminToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-o-admin@example.com", "admin");
        memberToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-o-member@example.com", "member");
        outsiderToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-o-outsider@example.com");
        // 同套餐升级版本 v2（席位 3→5、价格 100→200）
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, seat_count, status, published_at)"
                        + " SELECT 'pv00000o002', plan_id, 2, 200, 'CNY', 'monthly', 2000, 5,"
                        + " 'published', NOW(6) FROM business_plan_version WHERE id = (SELECT"
                        + " plan_version_id FROM business_subscription WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due'))",
                ORG_ID);
        upgradeVersionId = "pv00000o002";
        // 试用与个人受众版本（audience 负例）
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000o0t1',"
                        + " 'it-plan-trial-t14', 'trial', 'published')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, seat_count, status, published_at)"
                        + " VALUES ('pv00000o0t1', 'pl00000o0t1', 1, 0, 'CNY', 'monthly', 10, 1,"
                        + " 'published', NOW(6))");
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000o0p1',"
                        + " 'it-plan-personal-t14', 'personal', 'published')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, status, published_at) VALUES"
                        + " ('pv00000o0p1', 'pl00000o0p1', 1, 30, 'CNY', 'monthly', 3000,"
                        + " 'published', NOW(6))");
    }

    // ===== 订单-1：资料快照＋business_key 幂等（同参回读/异参拒）=====

    @Test
    void 下单资料快照持久化_同键同参回读_异参ORDER_REQUEST_CONFLICT() throws Exception {
        MvcResult created = upgradeOrder(ownerToken, 5)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("upgrade"))
                .andExpect(jsonPath("$.status").value("created"))
                .andReturn();
        String body = created.getResponse().getContentAsString();
        assertThat(body).contains("code_url"); // 渠道支付凭据（P-12 二维码）
        String orderId = com.jayway.jsonpath.JsonPath.read(body, "$.id");
        // purchase_context 同事务持久化（§7.4.7：组织/席位/购买者快照，创建后不可修改）
        String context = jdbc.queryForObject(
                "SELECT purchase_context FROM business_order WHERE id = ?", String.class, orderId);
        assertThat(context).contains(ORG_ID);
        assertThat((Integer) com.jayway.jsonpath.JsonPath.read(context, "$.seat_count"))
                .isEqualTo(5);
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        assertThat(outTradeNo).isNotBlank();
        assertThat(jdbc.queryForObject(
                        "SELECT expected_subscription_revision FROM business_order WHERE id = ?",
                        Integer.class,
                        orderId))
                .isEqualTo(1);
        // 同键同参 → 回读原订单（不建第二行）
        MvcResult replay = upgradeOrder(ownerToken, 5).andExpect(status().isOk()).andReturn();
        assertThat((String) com.jayway.jsonpath.JsonPath.read(
                        replay.getResponse().getContentAsString(), "$.id"))
                .isEqualTo(orderId);
        // 同键异参 → ORDER_REQUEST_CONFLICT（支付前拒绝，可换参重下单）——建团意图换组织名
        String firstVersionId = orgPlanVersionId();
        mvc.perform(orderBody(outsiderToken, firstVersionId, null, "组织甲", null))
                .andExpect(status().isOk());
        mvc.perform(orderBody(outsiderToken, firstVersionId, null, "组织乙", null))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORDER_REQUEST_CONFLICT"));
        // 快照不可修改：异参拒绝后原行 purchase_context 不变
        assertThat(jdbc.queryForObject(
                        "SELECT purchase_context FROM business_order WHERE id = ?",
                        String.class,
                        orderId))
                .isEqualTo(context);
    }

    // ===== 订单-3：渠道不可用明确失败（不冒充成功；真实渠道缺钥阻断）=====

    @Test
    void 渠道不可用明确失败PAYMENT_CHANNEL_UNAVAILABLE不建成功订单() throws Exception {
        // 通过环境变量形态注入渠道选择（uwork.payment.channel=wechat 无钥 → 不可用）
        String previous = System.getProperty("uwork.payment.channel");
        System.setProperty("uwork.payment.channel", "wechat");
        try {
            upgradeOrder(ownerToken, 5)
                    .andExpect(status().isServiceUnavailable())
                    .andExpect(jsonPath("$.code").value("PAYMENT_CHANNEL_UNAVAILABLE"));
            assertThat(jdbc.queryForObject(
                            "SELECT COUNT(*) FROM business_order", Integer.class))
                    .isZero(); // 不建伪成功订单
        } finally {
            if (previous == null) {
                System.clearProperty("uwork.payment.channel");
            } else {
                System.setProperty("uwork.payment.channel", previous);
            }
        }
    }

    // ===== 订单-4：audience 校验＋建团首购三项判定 =====

    @Test
    void audience仅组织_建团首购三项判定进建团分支() throws Exception {
        // trial 拒；个人版本阶段 5 不受理
        mvc.perform(orderBody(ownerToken, "pv00000o0t1", null, null, null))
                .andExpect(status().isBadRequest());
        mvc.perform(orderBody(ownerToken, "pv00000o0p1", null, null, null))
                .andExpect(status().isBadRequest());
        // 建团首购：无归属已验证个人＋organization 受众＋first → 订单主体=account、携组织资料
        MvcResult firstOrder = mvc.perform(orderBody(
                        outsiderToken,
                        orgPlanVersionId(),
                        null,
                        "新建团队组织",
                        "91330100MA2TEST02"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("first"))
                .andReturn();
        String firstBody = firstOrder.getResponse().getContentAsString();
        String firstId = com.jayway.jsonpath.JsonPath.read(firstBody, "$.id");
        Map0 order = orderRow(firstId);
        assertThat(order.ownerType).isEqualTo("account"); // 三项判定：account 主体＋first＋org 受众
        assertThat(String.valueOf(order.purchaseContext)).contains("新建团队组织");
        // 建团首购缺组织名 → 400
        mvc.perform(orderBody(outsiderToken, orgPlanVersionId(), null, null, null))
                .andExpect(status().isBadRequest());
        // 有归属账号（owner）不携组织信息下单 → 主体=本组织（续购/升级分支）
        MvcResult orgOrder = mvc.perform(orderBody(ownerToken, upgradeVersionId, 5, null, null))
                .andExpect(status().isOk())
                .andReturn();
        String orgOrderId = com.jayway.jsonpath.JsonPath.read(
                orgOrder.getResponse().getContentAsString(), "$.id");
        assertThat(orderRow(orgOrderId).ownerType).isEqualTo("organization");
    }

    // ===== 订单-5：下单权限（建团=无归属；续购/升级=owner/admin）=====

    @Test
    void 下单权限_建团无归属个人_组织变更owner或admin_member拒() throws Exception {
        // member（非管理角色）续购/升级 → ORG_ACCESS_DENIED
        mvc.perform(orderBody(memberToken, upgradeVersionId, 5, null, null))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        // admin 可下单
        mvc.perform(orderBody(adminToken, upgradeVersionId, 5, null, null))
                .andExpect(status().isOk());
        // 已归属账号尝试建团首购（携组织名）→ 拒（已有归属，ACCOUNT_ALREADY_IN_ORGANIZATION）
        mvc.perform(orderBody(ownerToken, orgPlanVersionId(), null, "重复建团", null))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACCOUNT_ALREADY_IN_ORGANIZATION"));
        // 订单轮询：下单账号本人可读
        MvcResult created = upgradeOrder(ownerToken, 5).andExpect(status().isOk()).andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
                        "/api/v1/orders/" + orderId)
                        .header("Authorization", ItAccounts.bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(orderId));
        // member 也可读（本组织 owner/admin 或下单本人——此处 admin 下单人读取）
        MvcResult adminOrder = mvc.perform(orderBody(adminToken, upgradeVersionId, 5, null, null))
                .andExpect(status().isOk())
                .andReturn();
        String adminOrderId = com.jayway.jsonpath.JsonPath.read(
                adminOrder.getResponse().getContentAsString(), "$.id");
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
                        "/api/v1/orders/" + adminOrderId)
                        .header("Authorization", ItAccounts.bearer(adminToken)))
                .andExpect(status().isOk());
        // 外部账号不可读他人订单
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
                        "/api/v1/orders/" + adminOrderId)
                        .header("Authorization", ItAccounts.bearer(outsiderToken)))
                .andExpect(status().isForbidden());
    }

    // ===== 装配助手 =====

    private record Map0(String ownerType, Object purchaseContext) {}

    private Map0 orderRow(String orderId) {
        return jdbc.query(
                "SELECT owner_type, purchase_context FROM business_order WHERE id = ?",
                (rs, i) -> new Map0(rs.getString(1), rs.getObject(2)),
                orderId).get(0);
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder orderBody(
            String token, String planVersionId, Integer seats, String orgName, String creditCode) {
        StringBuilder body = new StringBuilder("{\"plan_version_id\":\"" + planVersionId + "\"");
        if (seats != null) {
            body.append(",\"seats\":").append(seats);
        }
        if (orgName != null) {
            body.append(",\"organization_name\":\"").append(orgName).append("\"");
        }
        if (creditCode != null) {
            body.append(",\"credit_code\":\"").append(creditCode).append("\"");
        }
        body.append("}");
        return post("/api/v1/orders")
                .header("Authorization", ItAccounts.bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body.toString());
    }

    private org.springframework.test.web.servlet.ResultActions upgradeOrder(
            String token, int seats) throws Exception {
        return mvc.perform(orderBody(token, upgradeVersionId, seats, null, null));
    }

    private String orgPlanVersionId() {
        List<String> ids =
                jdbc.query(
                        "SELECT s.plan_version_id FROM business_subscription s WHERE s.owner_type ="
                                + " 'organization' AND s.owner_id = ? LIMIT 1",
                        (rs, i) -> rs.getString(1),
                        ORG_ID);
        return ids.get(0);
    }
}
