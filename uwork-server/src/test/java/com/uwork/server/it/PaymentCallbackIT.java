package com.uwork.server.it;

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
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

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
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-c-owner@example.com", 3);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-c-owner@example.com");
        // 续费版本（同套餐再购一月）与升级版本
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, seat_count, status, published_at)"
                        + " SELECT 'pv00000c002', plan_id, 2, 200, 'CNY', 'monthly', 2000, 5,"
                        + " 'published', NOW(6) FROM business_plan_version WHERE id = (SELECT"
                        + " plan_version_id FROM business_subscription WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due'))",
                ORG_ID);
    }

    // ===== 订单-2：回调验签＋同 out_trade_no 三次仅一次入账 =====

    @Test
    void 回调验签伪造拒_三次回调仅一次入账_失败回调closed() throws Exception {
        // 升级订单（fake 渠道：code_url 换 out_trade_no）
        MvcResult created = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000c002\",\"seats\":5}"))
                .andExpect(status().isOk())
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        String body = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":\"SUCCESS\","
                + "\"amount\":\"100.00\"}";
        // 伪造签名 → PAYMENT_CALLBACK_INVALID
        callback("fake", body, "bogus-signature").andExpect(status().isBadRequest());
        assertThat(orderStatus(orderId)).isEqualTo("created"); // 拒绝不改单
        // 伪造 out_trade_no（验签通过但订单不存在）→ PAYMENT_CALLBACK_INVALID
        String ghost = "{\"out_trade_no\":\"NO-SUCH-TRADE\",\"result\":\"SUCCESS\","
                + "\"amount\":\"1.00\"}";
        callback("fake", ghost, sign(ghost)).andExpect(status().isBadRequest());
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
                        "SELECT plan_version_id FROM business_subscription WHERE owner_type ="
                                + " 'organization' AND owner_id = ? AND status IN"
                                + " ('active','past_due')",
                        String.class,
                        ORG_ID))
                .isEqualTo("pv00000c002"); // 版本切换
        assertThat(jdbc.queryForObject(
                        "SELECT seat_count FROM business_plan_version WHERE id ="
                                + " 'pv00000c002'",
                        Integer.class))
                .isEqualTo(5); // 席位即时（版本切换即 5）
        // 失败回调（另单）：明确失败 → closed 不冒充成功
        MvcResult another = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000c002\",\"seats\":5}"))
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

    // ===== 装配助手 =====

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
