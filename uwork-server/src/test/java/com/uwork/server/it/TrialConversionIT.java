package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.api.ApiException;
import com.uwork.server.billing.GuardService;
import com.uwork.server.plan.TrialGrantService;
import java.math.BigDecimal;
import java.security.KeyPairGenerator;
import java.util.Base64;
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
 * 体验套餐与转化（计划 T-d03 云端半边；US-CLI-44；§5.3 体验套餐段；L1 后半数据基座）：
 * 注册即发放一次＋重复获取阻断（邮箱唯一＋幂等键双保险）；试用转正式联 T-d02 履约
 * （同事务结束体验订阅、批次保留、不重复发放体验积分）；到期翻转与迟到成功交错转
 * payment_conflict；耗尽/到期后历史可见（回看不删）＋新调用拦截（转化引导服务端半边）。
 * 客户端面（余额卡/转化引导文案）走组件测试，不在本 IT。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class TrialConversionIT extends ItBase {

    private static final String FAKE_SECRET = "it-fake-channel-secret";
    private static final String PERSONAL_V1 = "pv00000tc01"; // ¥30/3000 月付

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    @Autowired TrialGrantService trialGrants;
    @Autowired com.uwork.server.billing.SubscriptionExpiryJob expiryJob;
    @Autowired com.uwork.server.billing.RenewalRetryJob renewalJob;
    @Autowired GuardService guard;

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
        jdbc.update("DELETE FROM business_model_price");
        // 体验套餐 published（注册即发放，US-CLI-44 主路径）
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pln0000trial',"
                        + " 'trial-default', 'trial', 'published')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, bonus_credits, validity_days,"
                        + " status, published_at) VALUES ('plv0000trial', 'pln0000trial', 1, 0,"
                        + " 'CNY', 'one_time', 100, 0, 30, 'published', NOW(6))");
        // 个人正式套餐（转化目标）
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000tc01',"
                        + " 'it-plan-personal-tc', 'personal', 'published')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, validity_days, status, published_at)"
                        + " VALUES (?, 'pl00000tc01', 1, 30, 'CNY', 'monthly', 3000, 30,"
                        + " 'published', NOW(6))",
                PERSONAL_V1);
    }

    // ===== 重复获取阻断：注册发放一次（幂等键＋邮箱唯一双保险）=====

    @Test
    void 注册发放一次_重复获取阻断_幂等键兜底() throws Exception {
        String token = ItAccounts.registerAndLogin(mvc, mailBox, "t-d03-once@example.com");
        assertThat(token).isNotBlank();
        String accountId = accountId("t-d03-once@example.com");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE source = 'trial'",
                        Integer.class))
                .isEqualTo(1);
        // 发放路径重复触发（幂等键 trial:account_id 兜底）：不重复发放
        trialGrants.grantForAccount(accountId);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(1);
        // 同邮箱重复注册阻断（ACCOUNT_EMAIL_TAKEN）：无第二次发放
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"t-d03-once@example.com\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACCOUNT_EMAIL_TAKEN"));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE source = 'trial'",
                        Integer.class))
                .isEqualTo(1);
    }

    // ===== 试用转正式（联 T-d02 履约）：同事务结束体验订阅、批次保留、不重复发放体验积分 =====

    @Test
    void 试用转正式同事务履约_体验批次保留_不重复发放() throws Exception {
        String token = ItAccounts.registerAndLogin(mvc, mailBox, "t-d03-conv@example.com");
        String accountId = accountId("t-d03-conv@example.com");
        String trialSubscriptionId = activeSubscriptionId(accountId);
        MvcResult created = mvc.perform(order(token, PERSONAL_V1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("first"))
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        assertThat(jdbc.queryForObject(
                        "SELECT subscription_id FROM business_order WHERE id = ?", String.class,
                        orderId))
                .isEqualTo(trialSubscriptionId); // 试用锚点（§5.3）
        pay(orderId);
        // 试用行 canceled；正式行 active；批次=体验 100（保留）＋首购 3000，无重复体验批次
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_subscription WHERE id = ?",
                        String.class,
                        trialSubscriptionId))
                .isEqualTo("canceled");
        assertThat(jdbc.queryForObject(
                        "SELECT plan_version_id FROM business_subscription WHERE owner_type ="
                                + " 'account' AND owner_id = ? AND status IN ('active','past_due')",
                        String.class,
                        accountId))
                .isEqualTo(PERSONAL_V1);
        List<BigDecimal> remainings = jdbc.query(
                "SELECT remaining FROM business_credit_lot WHERE owner_type = 'account' AND"
                        + " owner_id = ? ORDER BY remaining",
                (rs, i) -> rs.getBigDecimal(1),
                accountId);
        assertThat(remainings).hasSize(2);
        assertThat(remainings.get(0)).isEqualByComparingTo("100");
        assertThat(remainings.get(1)).isEqualByComparingTo("3000");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE source = 'trial'",
                        Integer.class))
                .isEqualTo(1); // 不重复发放体验积分
        // 订阅卡读正式行（转化后视图）
        mvc.perform(get("/api/v1/me/subscription")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("active"))
                .andExpect(jsonPath("$.plan_version_id").value(PERSONAL_V1));
    }

    // ===== 到期翻转与迟到成功交错：陈旧转化订单转 payment_conflict（不吞款不误转化）=====

    @Test
    void 到期翻转后迟到成功转paymentConflict() throws Exception {
        String token = ItAccounts.registerAndLogin(mvc, mailBox, "t-d03-late@example.com");
        String accountId = accountId("t-d03-late@example.com");
        String trialSubscriptionId = activeSubscriptionId(accountId);
        String orderId = com.jayway.jsonpath.JsonPath.read(
                mvc.perform(order(token, PERSONAL_V1))
                        .andExpect(status().isOk())
                        .andReturn()
                        .getResponse()
                        .getContentAsString(),
                "$.id");
        // 支付窗口内试用到期翻转（revision+1）→ 迟到成功 revision 不匹配
        // （now 基准取库侧 period_end——本机 MySQL 与 JVM 存在时钟偏差，RenewalRetryIT 同防）
        jdbc.update(
                "UPDATE business_subscription SET period_end = NOW(6) - INTERVAL 1 HOUR WHERE"
                        + " id = ?",
                trialSubscriptionId);
        java.time.Instant pastEnd = jdbc.queryForObject(
                "SELECT period_end FROM business_subscription WHERE id = ?",
                java.sql.Timestamp.class,
                trialSubscriptionId).toInstant();
        assertThat(expiryJob.expireDue(pastEnd.plusSeconds(3600))).isEqualTo(1);
        pay(orderId);
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_order WHERE id = ?", String.class, orderId))
                .isEqualTo("payment_conflict");
        assertThat(jdbc.queryForObject(
                        "SELECT conflict_reason FROM business_order WHERE id = ?", String.class,
                        orderId))
                .contains("revision_mismatch");
        // 不误转化：无正式行、体验批次保留（D-03；人工处置路径 Q-1b）
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_subscription WHERE owner_type = 'account'"
                                + " AND owner_id = ? AND status IN ('active','past_due')",
                        Integer.class,
                        accountId))
                .isZero();
        assertThat(jdbc.queryForObject(
                        "SELECT remaining FROM business_credit_lot WHERE owner_type = 'account'"
                                + " AND owner_id = ? AND source = 'trial'",
                        BigDecimal.class,
                        accountId))
                .isEqualByComparingTo("100");
    }

    // ===== 历史可见负例：耗尽后回看不删＋新调用拦截（转化引导服务端半边）=====

    @Test
    void 耗尽后回看不删_新调用拦截引导() throws Exception {
        String token = ItAccounts.registerAndLogin(mvc, mailBox, "t-d03-used@example.com");
        String accountId = accountId("t-d03-used@example.com");
        String lotId = jdbc.queryForObject(
                "SELECT id FROM business_credit_lot WHERE owner_type = 'account' AND owner_id = ?",
                String.class,
                accountId);
        // 额度用尽（批次行不删、状态不变——消费至零的等价终态）
        jdbc.update(
                "UPDATE business_credit_lot SET remaining = 0 WHERE id = ?", lotId);
        // 回看不删：流水 grant 行仍在、批次行仍在（历史完全可见可回看）
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key"
                                + " = ?",
                        Integer.class,
                        "trial:" + accountId))
                .isEqualTo(1);
        mvc.perform(get("/api/v1/me/ledger").header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].type").value("grant"));
        mvc.perform(get("/api/v1/me/balance").header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.balance").value(0))
                .andExpect(jsonPath("$.lots.length()").value(0)); // 有效批次摘要只含有效批次
        // 新发送拦截（仅已发出的单次调用可完成——准入拒绝；US-CLI-46 半边联测归 T-d06）
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider,"
                        + " cache_in_prompt_tokens, rate_version, input_credits_per_ktok,"
                        + " output_credits_per_ktok, cache_read_credits_per_ktok,"
                        + " cache_write_credits_per_ktok, min_charge_credits, effective_from)"
                        + " VALUES ('prc000tc0g', 'model-a', 'deepseek', 0, 1, 1.7, 5.1, 0.17,"
                        + " 2.0, 0.1, '2026-01-01 00:00:00')");
        registerDevice(token);
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"rep-tc-used\",\"space_id\":\"spc000tc0001\","
                                + "\"model_id\":\"model-a\"}"))
                .andExpect(status().isOk());
        assertThatThrownBy(() -> guard.admitCall("rep-tc-used", "req-tc-used-1"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_INSUFFICIENT_CREDIT"));
        // 历史行未删（拦截不删历史）：批次行与流水行均在
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE id = ?", Integer.class,
                        lotId))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE owner_type ="
                                + " 'account' AND owner_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(1);
    }

    // ===== 到期：试用订阅翻 canceled（批次独立保留）＋到期提醒到账号邮箱 =====

    @Test
    void 试用到期翻canceled_批次独立保留_提醒到账号邮箱() throws Exception {
        mailBox.clear();
        String token = ItAccounts.registerAndLogin(mvc, mailBox, "t-d03-exp@example.com");
        String accountId = accountId("t-d03-exp@example.com");
        String trialSubscriptionId = activeSubscriptionId(accountId);
        // 到期提醒窗口（auto_renew=0 的试用订阅——个人收件人参数化）：前 7 天一封
        // （now 基准取库侧 period_end 反推，规避 MySQL/JVM 时钟偏差）
        jdbc.update(
                "UPDATE business_subscription SET period_end = NOW(6) + INTERVAL 6 DAY WHERE"
                        + " id = ?",
                trialSubscriptionId);
        java.time.Instant atSixDays = jdbc.queryForObject(
                "SELECT period_end FROM business_subscription WHERE id = ?",
                java.sql.Timestamp.class,
                trialSubscriptionId).toInstant().minusSeconds(6 * 86400L);
        assertThat(renewalJob.sendExpiryReminders(atSixDays)).isEqualTo(1);
        assertThat(renewalJob.sendExpiryReminders(atSixDays.plusSeconds(3600))).isZero(); // 幂等
        assertThat(mailBox.bodies().stream()
                        .filter(b -> b != null && b.contains("内到期")
                                && b.contains(trialSubscriptionId))
                        .count())
                .isEqualTo(1);
        // 到期翻转：canceled＋auto_renew=0＋revision+1；体验批次按自身 expires_at 独立保留
        jdbc.update(
                "UPDATE business_subscription SET period_end = NOW(6) - INTERVAL 1 HOUR WHERE"
                        + " id = ?",
                trialSubscriptionId);
        java.time.Instant pastEnd = jdbc.queryForObject(
                "SELECT period_end FROM business_subscription WHERE id = ?",
                java.sql.Timestamp.class,
                trialSubscriptionId).toInstant();
        assertThat(expiryJob.expireDue(pastEnd.plusSeconds(3600))).isEqualTo(1);
        var trial = jdbc.queryForMap(
                "SELECT status, auto_renew, revision FROM business_subscription WHERE id = ?",
                trialSubscriptionId);
        assertThat(trial.get("status")).isEqualTo("canceled");
        assertThat(Boolean.TRUE.equals(trial.get("auto_renew"))).isFalse();
        assertThat(((Number) trial.get("revision")).intValue()).isEqualTo(2);
        assertThat(jdbc.queryForObject(
                        "SELECT remaining FROM business_credit_lot WHERE owner_type = 'account'"
                                + " AND owner_id = ? AND source = 'trial'",
                        BigDecimal.class,
                        accountId))
                .isEqualByComparingTo("100"); // D-03 独立有效期
        // 订阅卡存续态（canned 行回最新行——回看不删）
        mvc.perform(get("/api/v1/me/subscription")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("canceled"));
    }

    // ===== 装配助手 =====

    private String accountId(String email) {
        return jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
    }

    private String activeSubscriptionId(String accountId) {
        return jdbc.queryForObject(
                "SELECT id FROM business_subscription WHERE owner_type = 'account' AND owner_id"
                        + " = ? AND status IN ('active','past_due')",
                String.class,
                accountId);
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder order(
            String token, String planVersionId) {
        return post("/api/v1/orders")
                .header("Authorization", ItAccounts.bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"plan_version_id\":\"" + planVersionId + "\"}");
    }

    private void pay(String orderId) throws Exception {
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        String amount = String.valueOf(
                jdbc.queryForObject(
                        "SELECT amount FROM business_order WHERE id = ?",
                        BigDecimal.class,
                        orderId));
        String body = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":\"SUCCESS\","
                + "\"amount\":\"" + amount + "\"}";
        mvc.perform(post("/api/v1/payments/callback/fake")
                        .header("X-Fake-Signature", sign(body))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());
    }

    /** 设备登记并绑定当前会话（GuardIT 先例形制）。 */
    private void registerDevice(String token) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"tc-dev\",\"platform\":\"darwin\",\"public_key\":\""
                                + Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex(der) + "\"}"))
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
