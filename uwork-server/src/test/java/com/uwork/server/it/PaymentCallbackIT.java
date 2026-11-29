package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.payment.manager.FakePaymentChannel;
import static org.assertj.core.api.Assertions.assertThat;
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

/** 支付回调链（计划 T07：订单-2；FakePaymentChannel 驱动；§5.12 幂等口径）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PaymentCallbackIT extends ItBase {

    private static final String ORG_ID = "org00000t15";
    private static final String FAKE_SECRET = "it-fake-channel-secret";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String ownerToken;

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
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-c-owner@example.com", 3);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-c-owner@example.com");
        // 升级套餐（席位 3→5）
        jdbc.update(
                "INSERT INTO business_plan (id, code, name, audience, status, price, currency,"
                        + " billing_cycle, credits_included, bonus_credits, seat_count, config_version)"
                        + " VALUES ('pl00000c002', 'it-upgrade-c15', 'IT组织升级套餐', 'organization',"
                        + " 'active', 200, 'CNY', 'monthly', 2000, 0, 5, 1)");
    }

    @Test
    void 未知合法支付回调审计并ack不触发履约() throws Exception {
        String ghost = "{\"out_trade_no\":\"NO-SUCH-TRADE\",\"result\":\"SUCCESS\","
                + "\"amount\":\"1.00\"}";
        callback("fake", ghost, sign(ghost)).andExpect(status().isOk());
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                        + " 'payment.callback_unknown' AND outcome = 'success'",
                Integer.class))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_order", Integer.class)).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot", Integer.class)).isZero();
    }

    // ===== 订单-2：回调验签＋同 out_trade_no 三次仅一次入账 =====

    @Test
    void 回调验签伪造拒_三次回调仅一次入账_失败回调closed() throws Exception {
        // 升级订单（fake 渠道：code_url 换 out_trade_no）
        MvcResult created = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_id\":\"pl00000c002\",\"config_version\":1}"))
                .andExpect(status().isOk())
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        // 金额取订单应付（整改 T03：金额比对启用后回调须回传与应付一致，旧测试同口径修正）
        String amount = jdbc.queryForObject(
                "SELECT amount FROM business_order WHERE id = ?", String.class, orderId);
        String body = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":\"SUCCESS\","
                + "\"amount\":\"" + amount + "\"}";
        // 伪造签名 → PAYMENT_CALLBACK_INVALID
        callback("fake", body, "bogus-signature").andExpect(status().isBadRequest());
        assertThat(orderStatus(orderId)).isEqualTo("created"); // 拒绝不改单
        // 伪造 out_trade_no（验签通过但订单不存在）→ ack 并审计
        String ghost = "{\"out_trade_no\":\"NO-SUCH-TRADE\",\"result\":\"SUCCESS\","
                + "\"amount\":\"1.00\"}";
        callback("fake", ghost, sign(ghost)).andExpect(status().isOk());
        // 未知渠道 → 400
        callback("unknown", body, sign(body)).andExpect(status().isBadRequest());
        // 同 out_trade_no 三次成功回调 → 仅一次入账（批次/流水各一，revision 恰 +1）
        int lotsBefore = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'organization'"
                        + " AND owner_id = ?",
                Integer.class,
                ORG_ID);
        for (int i = 0; i < 3; i++) {
            callback("fake", body, sign(body)).andExpect(status().isOk());
        }
        assertThat(orderStatus(orderId)).isEqualTo("paid");
        assertThat(jdbc.queryForObject(
                        "SELECT fulfillment_at IS NOT NULL FROM business_order WHERE id = ?",
                        Boolean.class,
                        orderId))
                .isTrue();
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(lotsBefore + 1); // 升级新版本批次一次（旧批次不收回）
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key"
                                + " = ?",
                        Integer.class,
                        orderId + ":first"))
                .isEqualTo(1); // grant 流水仅一条
        assertThat(jdbc.queryForObject(
                        "SELECT plan_id FROM business_plan_snapshot WHERE id = (SELECT"
                                + " plan_snapshot_id FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN"
                                + " ('active','past_due'))",
                        String.class,
                        ORG_ID))
                .isEqualTo("pl00000c002");
        assertThat(jdbc.queryForObject(
                        "SELECT seat_count FROM business_plan_snapshot WHERE id = (SELECT"
                                + " plan_snapshot_id FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN"
                                + " ('active','past_due'))",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(5);
        // 失败回调（另单）：明确失败 → closed 不冒充成功
        MvcResult another = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_id\":\"pl00000c002\",\"config_version\":1}"))
                .andExpect(status().isOk())
                .andReturn();
        String anotherId = com.jayway.jsonpath.JsonPath.read(
                another.getResponse().getContentAsString(), "$.id");
        String anotherNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, anotherId);
        String failBody = "{\"out_trade_no\":\"" + anotherNo + "\",\"result\":\"FAIL\","
                + "\"amount\":\"0\"}";
        callback("fake", failBody, sign(failBody)).andExpect(status().isOk());
        assertThat(orderStatus(anotherId)).isEqualTo("closed");
    }

    // ===== 整改 T03（F-02/F-03/F-05；P-R2）：回调状态机＋金额比对 =====

    /** F-02 红验①：已处置（closed）订单渠道重投 SUCCESS → 幂等 ack，订单/订阅/批次零变化（不复活履约）。 */
    @Test
    void 已处置closed订单重投SUCCESS不复活履约() throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_id\":\"pl00000c002\",\"config_version\":1}"))
                .andExpect(status().isOk())
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        // 失败回执 → closed（未履约）
        String failBody = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":\"FAIL\","
                + "\"amount\":\"0\"}";
        callback("fake", failBody, sign(failBody)).andExpect(status().isOk());
        assertThat(orderStatus(orderId)).isEqualTo("closed");
        int lotsBefore = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'organization'"
                        + " AND owner_id = ?",
                Integer.class,
                ORG_ID);
        // 渠道重投 SUCCESS（验签合法）：现状会复活履约——整改后仅幂等 ack
        String replayBody = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":\"SUCCESS\","
                + "\"amount\":\"" + orderAmount(orderId) + "\"}";
        callback("fake", replayBody, sign(replayBody)).andExpect(status().isOk());
        assertThat(orderStatus(orderId)).isEqualTo("closed"); // 终态 closed 不复活
        assertThat(jdbc.queryForObject(
                        "SELECT paid_at IS NULL AND fulfillment_at IS NULL FROM business_order"
                                + " WHERE id = ?",
                        Boolean.class,
                        orderId))
                .isTrue(); // 零入账零履约
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(lotsBefore); // 批次零变化
        assertThat(jdbc.queryForObject(
                        "SELECT plan_id FROM business_plan_snapshot WHERE id = (SELECT"
                                + " plan_snapshot_id FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN ('active','past_due'))",
                        String.class,
                        ORG_ID))
                .isNotEqualTo("pl00000c002"); // 订阅快照零变化（未切换）
    }

    /** F-03 红验②：验签合法但金额与应付不等 → payment_conflict（原因「金额不符」）不入账。 */
    @Test
    void 金额不符合法回调转paymentConflict不入账() throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_id\":\"pl00000c002\",\"config_version\":1}"))
                .andExpect(status().isOk())
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        int revisionBefore = jdbc.queryForObject(
                "SELECT revision FROM business_subscription WHERE owner_type = 'organization'"
                        + " AND owner_id = ? AND status IN ('active','past_due')",
                Integer.class,
                ORG_ID);
        // 0.01 对数百级应付订单（验签合法）：现状全额履约——整改后转冲突不入账
        String body = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":\"SUCCESS\","
                + "\"amount\":\"0.01\"}";
        callback("fake", body, sign(body)).andExpect(status().isOk());
        assertThat(orderStatus(orderId)).isEqualTo("payment_conflict");
        assertThat(jdbc.queryForObject(
                        "SELECT conflict_reason FROM business_order WHERE id = ?",
                        String.class,
                        orderId))
                .contains("金额不符");
        assertThat(jdbc.queryForObject(
                        "SELECT paid_at IS NOT NULL AND fulfillment_at IS NULL FROM business_order"
                                + " WHERE id = ?",
                        Boolean.class,
                        orderId))
                .isTrue(); // 保留 paid_at、不履约
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type ="
                                + " 'organization' AND owner_id = ?",
                        Integer.class,
                        ORG_ID))
                .isZero(); // 不入账
        assertThat(jdbc.queryForObject(
                        "SELECT revision FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(revisionBefore); // revision 零变化
        assertThat(jdbc.queryForObject(
                        "SELECT plan_id FROM business_plan_snapshot WHERE id = (SELECT"
                                + " plan_snapshot_id FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN ('active','past_due'))",
                        String.class,
                        ORG_ID))
                .isNotEqualTo("pl00000c002"); // 快照未切换
    }

    /** F-05 红验③：失败回执重放第二遍 → revision 不再 +1（关单未实际生效不重复 bump）。 */
    @Test
    void 失败回执重放不重复bump() throws Exception {
        // 续费订单（同版本＋席位不扩＝renewal）
        String basePlan = subscriptionPlanId();
        MvcResult created = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_id\":\"" + basePlan + "\",\"config_version\":1}"))
                .andExpect(status().isOk())
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        assertThat(jdbc.queryForObject(
                        "SELECT order_type FROM business_order WHERE id = ?",
                        String.class,
                        orderId))
                .isEqualTo("renewal");
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        // 关联订阅（回调半边按 order.subscription_id 翻 past_due；API 建单不落该列，任务建单才落）
        jdbc.update(
                "UPDATE business_order SET subscription_id = ? WHERE id = ?",
                subscriptionIdOf(), orderId);
        String failBody = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":\"FAIL\","
                + "\"amount\":\"0\"}";
        callback("fake", failBody, sign(failBody)).andExpect(status().isOk());
        assertThat(orderStatus(orderId)).isEqualTo("closed");
        int revisionAfterFirst = jdbc.queryForObject(
                "SELECT revision FROM business_subscription WHERE owner_type = 'organization'"
                        + " AND owner_id = ? AND status IN ('active','past_due')",
                Integer.class,
                ORG_ID);
        // 重放同一失败回执：关单不再生效（已 closed）→ revision 不再 +1
        callback("fake", failBody, sign(failBody)).andExpect(status().isOk());
        assertThat(jdbc.queryForObject(
                        "SELECT revision FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(revisionAfterFirst);
    }

    // ===== 装配助手 =====

    private String orderAmount(String orderId) {
        return jdbc.queryForObject(
                "SELECT amount FROM business_order WHERE id = ?", String.class, orderId);
    }

    private String subscriptionPlanId() {
        return jdbc.queryForObject(
                "SELECT ps.plan_id FROM business_subscription s JOIN business_plan_snapshot ps"
                        + " ON ps.id = s.plan_snapshot_id WHERE s.owner_type = 'organization'"
                        + " AND s.owner_id = ? AND status IN ('active','past_due')",
                String.class,
                ORG_ID);
    }

    private String subscriptionIdOf() {
        return jdbc.queryForObject(
                "SELECT id FROM business_subscription WHERE owner_type = 'organization'"
                        + " AND owner_id = ? AND status IN ('active','past_due')",
                String.class,
                ORG_ID);
    }

    private String orderStatus(String orderId) {
        return jdbc.queryForObject(
                "SELECT status FROM business_order WHERE id = ?", String.class, orderId);
    }

    private org.springframework.test.web.servlet.ResultActions callback(
            String channel, String body, String signature) throws Exception {
        return mvc.perform(post("/api/v1/payments/callback/" + channel)
                .header("X-Fake-Signature", signature)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }

    private String sign(String body) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(FAKE_SECRET.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                    "HmacSHA256"));
            return java.util.HexFormat.of()
                    .formatHex(mac.doFinal(body.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
