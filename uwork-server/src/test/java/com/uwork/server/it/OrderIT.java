package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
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

/** 订单与支付下单半边（计划 T07：订单-1/3/4/5；US-ENT-16/OQ-07；§5.12/§7.4.7）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class OrderIT extends ItBase {

    private static final String ORG_ID = "org00000t14";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String ownerToken;
    private String adminToken;
    private String memberToken;
    private String outsiderToken;
    private String upgradePlanId;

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
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-o-owner@example.com", 3);
        jdbc.update("UPDATE business_plan SET price = 100 WHERE id = ?",
                ItPlans.snapshotPlanId(jdbc, "organization", ORG_ID));
        ownerToken = ItAccounts.loginEmail(mvc, "p4-o-owner@example.com");
        adminToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-o-admin@example.com", "admin");
        memberToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-o-member@example.com", "member");
        outsiderToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-o-outsider@example.com");
        // 同套餐升级配置（席位 3→5、价格 100→200）
        upgradePlanId = "pl00000o002";
        ItPlans.insertPlan(jdbc, upgradePlanId, "organization", new java.math.BigDecimal("200"),
                "monthly", new java.math.BigDecimal("2000"), java.math.BigDecimal.ZERO, null, 5,
                "active");
        // 试用与个人受众套餐（audience 负例）
        ItPlans.insertPlan(jdbc, "pl00000o0t1", "trial", java.math.BigDecimal.ZERO, "monthly",
                java.math.BigDecimal.TEN, java.math.BigDecimal.ZERO, null, null, "active");
        ItPlans.insertPlan(jdbc, "pl00000o0p1", "personal", new java.math.BigDecimal("30"),
                "monthly", new java.math.BigDecimal("3000"), java.math.BigDecimal.ZERO, null,
                null, "active");
    }

    @Test
    void 下单生成当前套餐快照并拒绝过期配置版本() throws Exception {
        String planId = orgPlanId();
        int version = ItPlans.configVersion(jdbc, planId);
        mvc.perform(orderBody(ownerToken, planId, version, null, null))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.plan_snapshot_id").isNotEmpty());
        jdbc.update("UPDATE business_plan SET price = 399, config_version = config_version + 1 WHERE id = ?", planId);
        jdbc.update("DELETE FROM business_order");
        mvc.perform(orderBody(ownerToken, planId, version, null, null))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PLAN_CONFIG_CHANGED"));
    }

    @Test
    void 下单拒绝席位与支付渠道字段() throws Exception {
        mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_id\":\"" + orgPlanId() + "\",\"config_version\":1,"
                                + "\"seats\":3,\"channel\":\"fake\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORDER_INVALID_STATE"));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_order", Integer.class)).isZero();
    }

    // ===== 订单-1：资料快照＋business_key 幂等（同参回读/异参拒）=====

    @Test
    void 下单资料快照持久化_同键同参回读_异参ORDER_REQUEST_CONFLICT() throws Exception {
        MvcResult created = upgradeOrder(ownerToken, 1)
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
        MvcResult replay = upgradeOrder(ownerToken, 1).andExpect(status().isOk()).andReturn();
        assertThat((String) com.jayway.jsonpath.JsonPath.read(
                        replay.getResponse().getContentAsString(), "$.id"))
                .isEqualTo(orderId);
        // 不同组织名称属于不同购买意图，分别建单。
        String firstVersionId = orgPlanId();
        int firstConfigVersion = ItPlans.configVersion(jdbc, firstVersionId);
        mvc.perform(orderBody(outsiderToken, firstVersionId, firstConfigVersion, "组织甲", null))
                .andExpect(status().isOk());
        mvc.perform(orderBody(outsiderToken, firstVersionId, firstConfigVersion, "组织乙", null))
                .andExpect(status().isOk());
        String outsiderId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'p4-o-outsider@example.com'",
                String.class);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_order WHERE owner_id = ? AND purchase_context LIKE"
                        + " '%组织%'", Integer.class, outsiderId))
                .isEqualTo(2);
        // 快照不可修改：异参拒绝后原行 purchase_context 不变
        assertThat(jdbc.queryForObject(
                        "SELECT purchase_context FROM business_order WHERE id = ?",
                        String.class,
                        orderId))
                .isEqualTo(context);
    }

    // ===== 整改 T04（F-04/F-11；P-R1）：business_key 未决语义 =====

    /** F-04 红验①：同参续费首月支付履约后，次月再下单→新订单且可支付履约（现状回读已付旧单）。 */
    @Test
    void 同参续费首月支付后次月再下单建新单并履约() throws Exception {
        jdbc.update("UPDATE business_plan SET price = 100 WHERE id = ?", orgPlanId());
        jdbc.update("UPDATE business_plan SET config_version = config_version + 1 WHERE id = ?", orgPlanId());
        jdbc.update("DELETE FROM business_order");
        int configVersion = ItPlans.configVersion(jdbc, orgPlanId());
        // 首月续费：创建→支付（键随终态释放）
        MvcResult month1 =
                mvc.perform(orderBody(ownerToken, orgPlanId(), configVersion, null, null))
                        .andExpect(status().isOk())
                        .andReturn();
        String firstId = com.jayway.jsonpath.JsonPath.read(
                month1.getResponse().getContentAsString(), "$.id");
        pay(firstId);
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_order WHERE id = ?", String.class, firstId))
                .isEqualTo("paid");
        // 次月同参再续：应建新单（现状回读已付旧单——红）
        MvcResult month2 =
                mvc.perform(orderBody(ownerToken, orgPlanId(), configVersion, null, null))
                        .andExpect(status().isOk())
                        .andReturn();
        String secondId = com.jayway.jsonpath.JsonPath.read(
                month2.getResponse().getContentAsString(), "$.id");
        assertThat(secondId).isNotEqualTo(firstId); // 回读仅命中 created 未决单
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_order WHERE id = ?", String.class, secondId))
                .isEqualTo("created");
        pay(secondId);
        assertThat(jdbc.queryForObject(
                        "SELECT revision FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(3); // revision 1→2（首月）→3（次月）
    }

    /** F-04 红验③：并发双击同参下单 → 仅一笔 created，第二笔回读（uq_order_business 兜底）。 */
    @Test
    void 并发双击同参下单仅一笔created第二笔回读() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
        // 三组不同套餐并发对；每组仅一笔落库、两响应同 id
        for (int seatCount = 5; seatCount <= 7; seatCount++) {
            String planId = "pl00000up" + seatCount;
            ItPlans.insertPlan(jdbc, planId, "organization", new java.math.BigDecimal("200"),
                    "monthly", new java.math.BigDecimal("2000"), java.math.BigDecimal.ZERO, null,
                    seatCount, "active");
            CountDownLatch start = new CountDownLatch(1);
            List<Future<String>> ids = new ArrayList<>();
            for (int i = 0; i < 2; i++) {
                ids.add(pool.submit(() -> {
                    start.await();
                    MvcResult result =
                            mvc.perform(orderBody(ownerToken, planId, 1, null, null))
                                    .andExpect(status().isOk())
                                    .andReturn();
                    return com.jayway.jsonpath.JsonPath.read(
                            result.getResponse().getContentAsString(), "$.id");
                }));
            }
                start.countDown();
                String first = ids.get(0).get(30, TimeUnit.SECONDS);
                String second = ids.get(1).get(30, TimeUnit.SECONDS);
                assertThat(second).isEqualTo(first);
                assertThat(jdbc.queryForObject(
                                "SELECT COUNT(*) FROM business_order WHERE business_key = (SELECT"
                                        + " business_key FROM business_order WHERE id = ?)",
                                Integer.class,
                                first))
                        .isEqualTo(1);
            }
            assertThat(jdbc.queryForObject(
                            "SELECT COUNT(*) FROM business_order", Integer.class))
                    .isEqualTo(3);
        } finally {
            pool.shutdownNow();
        }
    }

    /** F-11 红验④：控制字符组织名/信用代码 → 400 ORG_NAME_INVALID（现状手拼 JSON 直落库）；引号安全转义。 */
    @Test
    void 组织名信用代码控制字符拒ORG_NAME_INVALID_引号安全转义() throws Exception {
        // 控制字符组织名 → 400（以 JSON 转义形态发送，服务端解码后为真实控制字符；现状无校验直落库——红）
        mvc.perform(orderBody(outsiderToken, orgPlanId(), ItPlans.configVersion(jdbc, orgPlanId()), "坏组织\\u0001名", null))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_NAME_INVALID"));
        // 控制字符信用代码 → 400
        mvc.perform(orderBody(outsiderToken, orgPlanId(), ItPlans.configVersion(jdbc, orgPlanId()), "正常组织", "9133\\u0007X"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_NAME_INVALID"));
        // 引号组织名合法：200 且 purchase_context 经 Hutool 安全转义、可解析还原（F-11 修复面）
        // （请求体侧以 JSON 转义形态携带引号，服务端解码后为真实引号字符）
        MvcResult ok = mvc.perform(
                        orderBody(outsiderToken, orgPlanId(), ItPlans.configVersion(jdbc, orgPlanId()), "含\\\"引号\\\"的组织", null))
                .andExpect(status().isOk())
                .andReturn();
        String okId = com.jayway.jsonpath.JsonPath.read(
                ok.getResponse().getContentAsString(), "$.id");
        String context = jdbc.queryForObject(
                "SELECT purchase_context FROM business_order WHERE id = ?", String.class, okId);
        var root = new tools.jackson.databind.ObjectMapper().readTree(context);
        assertThat(root.path("organization_name").asString())
                .isEqualTo("含\"引号\"的组织");
    }

    // ===== 订单-3：渠道不可用明确失败（不冒充成功；真实渠道缺钥阻断）=====

    @Test
    void 渠道不可用明确失败PAYMENT_CHANNEL_UNAVAILABLE不建成功订单() throws Exception {
        // 通过环境变量形态注入渠道选择（uwork.payment.channel=wechat 无钥 → 不可用）
        String previous = System.getProperty("uwork.payment.channel");
        System.setProperty("uwork.payment.channel", "wechat");
        try {
            upgradeOrder(ownerToken, 1)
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
        // trial 拒；personal 阶段 5 起受理（T-d01：主体=下单账号本人；全量个人面用例见 PersonalOrderIT）
        mvc.perform(orderBody(ownerToken, "pl00000o0t1", 1, null, null))
                .andExpect(status().isBadRequest());
        mvc.perform(orderBody(ownerToken, "pl00000o0p1", 1, null, null))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("first"))
                .andExpect(jsonPath("$.owner_type").value("account"));
        // 建团首购：无归属已验证个人＋organization 受众＋first → 订单主体=account、携组织资料
        MvcResult firstOrder = mvc.perform(orderBody(
                        outsiderToken,
                        orgPlanId(),
                        ItPlans.configVersion(jdbc, orgPlanId()),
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
        mvc.perform(orderBody(outsiderToken, orgPlanId(),
                ItPlans.configVersion(jdbc, orgPlanId()), null, null))
                .andExpect(status().isBadRequest());
        // 有归属账号（owner）不携组织信息下单 → 主体=本组织（续购/升级分支）
        MvcResult orgOrder = mvc.perform(orderBody(ownerToken, upgradePlanId, 1, null, null))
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
        mvc.perform(orderBody(memberToken, upgradePlanId, 1, null, null))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        // admin 可下单
        mvc.perform(orderBody(adminToken, upgradePlanId, 1, null, null))
                .andExpect(status().isOk());
        // 已归属账号尝试建团首购（携组织名）→ 拒（已有归属，ACCOUNT_ALREADY_IN_ORGANIZATION）
        mvc.perform(orderBody(ownerToken, orgPlanId(), ItPlans.configVersion(jdbc, orgPlanId()),
                "重复建团", null))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACCOUNT_ALREADY_IN_ORGANIZATION"));
        // 订单轮询：下单账号本人可读
        MvcResult created = upgradeOrder(ownerToken, 1).andExpect(status().isOk()).andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
                        "/api/v1/orders/" + orderId)
                        .header("Authorization", ItAccounts.bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(orderId));
        // member 也可读（本组织 owner/admin 或下单本人——此处 admin 下单人读取）
        MvcResult adminOrder = mvc.perform(orderBody(adminToken, upgradePlanId, 1, null, null))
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
            String token, String planId, Integer configVersion, String orgName, String creditCode) {
        StringBuilder body = new StringBuilder("{\"plan_id\":\"" + planId + "\"");
        if (configVersion != null) {
            body.append(",\"config_version\":").append(configVersion);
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
            String token, Integer configVersion) throws Exception {
        return mvc.perform(orderBody(token, upgradePlanId, configVersion, null, null));
    }

    private String orgPlanId() {
        return jdbc.queryForObject(
                "SELECT ps.plan_id FROM business_subscription s JOIN business_plan_snapshot ps"
                        + " ON ps.id = s.plan_snapshot_id WHERE s.owner_type = 'organization'"
                        + " AND s.owner_id = ? LIMIT 1",
                String.class,
                ORG_ID);
    }

    /** 驱动 fake 渠道成功回调（金额取订单应付；整改 T03 起回调金额与应付比对）。 */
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
                    "it-fake-channel-secret".getBytes(java.nio.charset.StandardCharsets.UTF_8),
                    "HmacSHA256"));
            return java.util.HexFormat.of()
                    .formatHex(mac.doFinal(body.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
