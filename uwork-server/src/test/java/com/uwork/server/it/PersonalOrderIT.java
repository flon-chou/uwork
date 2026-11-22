package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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

/**
 * 个人购买面（计划 T-d01；US-CLI-42；§5.9/§5.12）：POST /api/v1/orders 受理 personal（主体=下单
 * 账号本人 owner_type='account'，first 同一机制参数化扩展）；一次性充值包沿 first 批次路径无订阅行；
 * GET /api/v1/me/balance＋GET /api/v1/me/ledger（precision=estimated|final＋platform_covered 尾差
 * 单列）；游客浏览公开套餐可、下单拒；购前告知数据齐备（公开套餐端点要素断言——告知为前端展示）。
 * 红验：个人 audience 现状被拒（OrderService 仅受理 organization）→ 受理后过。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PersonalOrderIT extends ItBase {

    private static final String FAKE_SECRET = "it-fake-channel-secret";
    /** 个人月付 v1（¥30/3000 积分）与升级 v2（¥90/9000）＋一次性充值包（¥10/1000）。 */
    private static final String MONTHLY_V1 = "pv00000me01";
    private static final String MONTHLY_V2 = "pv00000me02";
    private static final String ONE_TIME = "pv00000me0c";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    @BeforeEach
    void setup() {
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
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_plan");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        // 个人受众：订阅月付两版本＋一次性充值包（均 published）
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000me01',"
                        + " 'it-plan-personal-me', 'personal', 'published')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, validity_days, status, published_at)"
                        + " VALUES (?, 'pl00000me01', 1, 30, 'CNY', 'monthly', 3000, 30,"
                        + " 'published', NOW(6))",
                MONTHLY_V1);
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, validity_days, status, published_at)"
                        + " VALUES (?, 'pl00000me01', 2, 90, 'CNY', 'monthly', 9000, 30,"
                        + " 'published', NOW(6))",
                MONTHLY_V2);
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, validity_days, status, published_at)"
                        + " VALUES (?, 'pl00000me01', 3, 10, 'CNY', 'one_time', 1000, 365,"
                        + " 'published', NOW(6))",
                ONE_TIME);
        // trial 受众版本（负例：trial 仍不受理下单；种子保持 draft——published 会向注册账号
        // 自动发放体验批次（TrialGrantService），干扰无试用基线的个人首购用例）
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000me0t',"
                        + " 'it-plan-trial-me', 'trial', 'draft')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, status) VALUES"
                        + " ('pv00000me0t', 'pl00000me0t', 1, 0, 'CNY', 'monthly', 100, 'draft')");
    }

    // ===== 个人下单-1：首购受理→Fake 回调→订阅激活＋批次入账（红验：现状仅 organization 被拒）=====

    @Test
    void 个人首购受理_回调履约_订阅激活批次入账() throws Exception {
        String token = newUser("t-d01-buy@example.com");
        MvcResult created = mvc.perform(order(token, MONTHLY_V1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("first"))
                .andExpect(jsonPath("$.status").value("created"))
                .andExpect(jsonPath("$.owner_type").value("account"))
                .andReturn();
        assertThat(created.getResponse().getContentAsString()).contains("code_url"); // 渠道凭据（P-12）
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        pay(orderId);
        String accountId = accountId("t-d01-buy@example.com");
        // 履约：订单 paid＋账号订阅 active＋批次 source='purchase'＋grant 流水（幂等键 order:first）
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_order WHERE id = ?", String.class, orderId))
                .isEqualTo("paid");
        var subscription = jdbc.queryForMap(
                "SELECT status, plan_version_id, owner_type, owner_id FROM business_subscription"
                        + " WHERE owner_type = 'account' AND owner_id = ?",
                accountId);
        assertThat(subscription.get("status")).isEqualTo("active");
        assertThat(String.valueOf(subscription.get("plan_version_id"))).isEqualTo(MONTHLY_V1);
        var lot = jdbc.queryForMap(
                "SELECT source, amount, remaining FROM business_credit_lot WHERE owner_type ="
                        + " 'account' AND owner_id = ?",
                accountId);
        assertThat(lot.get("source")).isEqualTo("purchase");
        assertThat(((java.math.BigDecimal) lot.get("remaining")).intValue()).isEqualTo(3000);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key"
                                + " = ?",
                        Integer.class,
                        orderId + ":first"))
                .isEqualTo(1);
        // 主体行就位（消费链同源）
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_billing_subject WHERE owner_type ="
                                + " 'account' AND owner_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(1);
        // 余额端点：余额＋有效批次摘要（US-CLI-43 余额卡数据源）
        mvc.perform(get("/api/v1/me/balance").header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.balance").value(3000))
                .andExpect(jsonPath("$.lots.length()").value(1))
                .andExpect(jsonPath("$.lots[0].source").value("purchase"))
                .andExpect(jsonPath("$.lots[0].remaining").value(3000));
        // 流水端点：grant 行（precision=final）
        mvc.perform(get("/api/v1/me/ledger").header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].type").value("grant"))
                .andExpect(jsonPath("$.items[0].precision").value("final"));
    }

    // ===== 个人下单-2：重复回调仅一次入账（§5.12 幂等）=====

    @Test
    void 重复回调仅一次入账() throws Exception {
        String token = newUser("t-d01-idem@example.com");
        String orderId = createdId(order(token, MONTHLY_V1));
        pay(orderId);
        pay(orderId); // 重放
        String accountId = accountId("t-d01-idem@example.com");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT remaining FROM business_credit_lot WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        java.math.BigDecimal.class,
                        accountId))
                .isEqualByComparingTo("3000");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_subscription WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(1);
    }

    // ===== 个人下单-3：一次性充值包沿 first 批次路径、无订阅行 =====

    @Test
    void 一次性充值包沿first批次路径_无订阅行() throws Exception {
        String token = newUser("t-d01-onetime@example.com");
        String orderId = createdId(order(token, ONE_TIME));
        pay(orderId);
        String accountId = accountId("t-d01-onetime@example.com");
        var lot = jdbc.queryForMap(
                "SELECT source, remaining FROM business_credit_lot WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                accountId);
        assertThat(((java.math.BigDecimal) lot.get("remaining")).intValue()).isEqualTo(1000);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_subscription WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        Integer.class,
                        accountId))
                .isZero(); // one_time 无订阅行
        // 已有订阅账号买充值包：同样只发批次，不动订阅（one_time 无升降级）
        String second = createdId(order(token, MONTHLY_V1));
        pay(second);
        String third = createdId(order(token, ONE_TIME));
        assertThat((String) com.jayway.jsonpath.JsonPath.read(
                        mvc.perform(order(token, ONE_TIME))
                                .andReturn()
                                .getResponse()
                                .getContentAsString(),
                        "$.order_type"))
                .isEqualTo("first"); // 同参回读未决单
        pay(third);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_subscription WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT SUM(remaining) FROM business_credit_lot WHERE owner_type ="
                                + " 'account' AND owner_id = ?",
                        java.math.BigDecimal.class,
                        accountId))
                .isEqualByComparingTo("5000");
    }

    // ===== 个人下单-4：游客浏览公开套餐可＋购前告知数据齐备；未登录下单拒 =====

    @Test
    void 游客浏览公开套餐可_购前告知数据齐备_未登录下单拒() throws Exception {
        // 免登录公开卡（US-CLI-42 游客判据）：audience=personal 在售卡含下单定位符与告知要素
        MvcResult plans = mvc.perform(get("/api/v1/public/plans?audience=personal"))
                .andExpect(status().isOk())
                .andReturn();
        String body = plans.getResponse().getContentAsString();
        assertThat(body).contains(MONTHLY_V1); // plan_version_id 下单定位符（F-28）
        String monthly = "$[0].versions[?(@.plan_version_id=='" + MONTHLY_V1 + "')].";
        // 购前告知（积分不可兑换法币/过期不补）为前端展示：服务端断言价格/含积分/有效期齐备可渲染
        assertThat(((Number) firstOf(com.jayway.jsonpath.JsonPath.read(body, monthly + "price")))
                .doubleValue())
                .isEqualTo(30.0);
        assertThat(((Number) firstOf(
                        com.jayway.jsonpath.JsonPath.read(body, monthly + "credits_included")))
                .intValue())
                .isEqualTo(3000);
        assertThat(((Number) firstOf(
                        com.jayway.jsonpath.JsonPath.read(body, monthly + "validity_days")))
                .intValue())
                .isEqualTo(30);
        // 未登录下单拒（购买引导登录）
        mvc.perform(post("/api/v1/orders")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"" + MONTHLY_V1 + "\"}"))
                .andExpect(status().isUnauthorized());
    }

    // ===== 个人下单-5：trial 受众仍不受理（audience 白名单=organization|personal）=====

    @Test
    void trial受众仍不受理下单() throws Exception {
        String token = newUser("t-d01-trial@example.com");
        // 用例内发布 trial 版本（注册已发生，不再触发自动发放）
        jdbc.update("UPDATE business_plan_version SET status = 'published' WHERE id ="
                + " 'pv00000me0t'");
        mvc.perform(order(token, "pv00000me0t"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORDER_INVALID_STATE"));
    }

    // ===== 个人下单-6：余额/流水类型区分——precision 映射＋platform_covered 尾差单列 =====

    @Test
    void 流水精度标注与尾差单列() throws Exception {
        String token = newUser("t-d01-ledger@example.com");
        String orderId = createdId(order(token, MONTHLY_V1));
        pay(orderId);
        String accountId = accountId("t-d01-ledger@example.com");
        String lotId = jdbc.queryForObject(
                "SELECT id FROM business_credit_lot WHERE owner_type = 'account' AND owner_id = ?",
                String.class,
                accountId);
        // 在途估算消费：usage precision='estimated'＋对应 consume 流水（ref_id=request_id 关联）
        jdbc.update(
                "INSERT INTO business_usage_record (id, reply_id, request_id, model_id, seq,"
                        + " source, `precision`, is_billable, non_token_items, pricing_snapshot,"
                        + " raw_credits) VALUES ('usg000me001', 'rep-me-1', 'req-me-1',"
                        + " 'model-a', 1, 'model_call', 'estimated', 1, '[]', '{}', 2.5)");
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                        + " entry_type, delta, balance_after, ref_type, ref_id, rate_version,"
                        + " idempotency_key) VALUES (?, 'account', ?, 'consume', -2.5, 2997.5,"
                        + " 'usage', 'req-me-1', 1, 'consume:seed-me-1')",
                lotId,
                accountId);
        // 最终实测消费：usage precision='measured' → final
        jdbc.update(
                "INSERT INTO business_usage_record (id, reply_id, request_id, model_id, seq,"
                        + " source, `precision`, is_billable, non_token_items, pricing_snapshot,"
                        + " raw_credits) VALUES ('usg000me002', 'rep-me-1', 'req-me-2',"
                        + " 'model-a', 1, 'model_call', 'measured', 1, '[]', '{}', 1.5)");
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                        + " entry_type, delta, balance_after, ref_type, ref_id, rate_version,"
                        + " idempotency_key) VALUES (?, 'account', ?, 'consume', -1.5, 2996,"
                        + " 'usage', 'req-me-2', 1, 'consume:seed-me-2')",
                lotId,
                accountId);
        // 尾差：settle 批次 platform_covered>0 → platform_covered 单列（不混入消费）
        jdbc.update(
                "INSERT INTO business_settle_batch (reply_id, account_id, device_id,"
                        + " auth_session_id, space_id, owner_type, owner_id, status, rate_version,"
                        + " rules_version, rules_snapshot, pricing_snapshot, accrued_credits,"
                        + " settled_credits, platform_covered_credits, opened_at, expires_at,"
                        + " last_activity_at, settled_at, finished_reason) VALUES"
                        + " ('rep-me-1', ?, 'dev000me001', 'ses000me001', 'sp000me0001',"
                        + " 'account', ?, 'closed', 1, 1, '{}', '{}', 4.5, 4, 0.5, NOW(6),"
                        + " NOW(6) + INTERVAL 1 DAY, NOW(6), NOW(6), 'completed')",
                accountId,
                accountId);
        MvcResult ledger = mvc.perform(get("/api/v1/me/ledger")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andReturn();
        String body = ledger.getResponse().getContentAsString();
        assertThat((Integer) com.jayway.jsonpath.JsonPath.read(body, "$.total")).isEqualTo(4);
        // estimated 在途估算 / final 最终实测：逐行按 ref_id 断言
        assertThat(String.valueOf(
                        firstOf(com.jayway.jsonpath.JsonPath.read(
                                body, "$.items[?(@.ref_id=='req-me-1')].precision"))))
                .isEqualTo("estimated");
        assertThat(String.valueOf(
                        firstOf(com.jayway.jsonpath.JsonPath.read(
                                body, "$.items[?(@.ref_id=='req-me-2')].precision"))))
                .isEqualTo("final");
        // 尾差单列：type=platform_covered、credits=0.5，非 consume
        assertThat(String.valueOf(
                        firstOf(com.jayway.jsonpath.JsonPath.read(
                                body, "$.items[?(@.type=='platform_covered')].ref_id"))))
                .isEqualTo("rep-me-1");
        assertThat(((Number) firstOf(com.jayway.jsonpath.JsonPath.read(
                        body, "$.items[?(@.type=='platform_covered')].credits")))
                .doubleValue())
                .isEqualTo(0.5);
        // 分页：size=2 首页两行＋total 不变
        MvcResult page1 = mvc.perform(get("/api/v1/me/ledger?page=0&size=2")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andReturn();
        assertThat((Integer) com.jayway.jsonpath.JsonPath.read(
                        page1.getResponse().getContentAsString(), "$.items.length()"))
                .isEqualTo(2);
        assertThat((Integer) com.jayway.jsonpath.JsonPath.read(
                        page1.getResponse().getContentAsString(), "$.total"))
                .isEqualTo(4);
    }

    // ===== 装配助手 =====

    /** JsonPath 过滤路径返回数组：取首元素（过滤命中唯一时）。 */
    private static Object firstOf(Object jsonArray) {
        return ((List<?>) jsonArray).get(0);
    }

    private String newUser(String email) throws Exception {
        return ItAccounts.registerUser(mvc, mailBox, jdbc, email);
    }

    private String accountId(String email) {
        return jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder order(
            String token, String planVersionId) {
        return post("/api/v1/orders")
                .header("Authorization", ItAccounts.bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"plan_version_id\":\"" + planVersionId + "\"}");
    }

    private String createdId(
            org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request)
            throws Exception {
        MvcResult result = mvc.perform(request).andExpect(status().isOk()).andReturn();
        return com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.id");
    }

    /** 驱动 fake 渠道成功回调（金额取订单应付；§5.12 回调金额比对）。 */
    private void pay(String orderId) throws Exception {
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        String amount = String.valueOf(
                jdbc.queryForObject(
                        "SELECT amount FROM business_order WHERE id = ?",
                        java.math.BigDecimal.class,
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
                    FAKE_SECRET.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                    "HmacSHA256"));
            return java.util.HexFormat.of()
                    .formatHex(mac.doFinal(body.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
