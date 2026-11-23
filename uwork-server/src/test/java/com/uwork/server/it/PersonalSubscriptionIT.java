package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.api.ApiException;
import com.uwork.server.billing.GuardService;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.security.KeyPairGenerator;
import java.time.Duration;
import java.time.Instant;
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
 * 订阅生命周期个人半边（计划 T-d02；US-CLI-73；§5.3/§5.12；L10）：订阅卡/auto-renew/退订
 * （空态 SUBSCRIPTION_NOT_FOUND）；升级差价 (新−旧)×剩余天数/周期天数 回调后立即生效；
 * 试用转正式同事务（试用行 canceled、批次保留）；past_due 重试至多 3 次→到期 canceled
 * （RenewalRetryJob/SubscriptionExpiryJob 同任务同口径参数化）；并发升级仅一笔生效另一
 * payment_conflict；one_time 无升降级；无降级入口（服务端无降级订单类型）；订阅有效余额零
 * 仍拒新调用。复用断言优先＝组织侧 FulfillmentIT/RenewalRetryIT 先例直接映射个人主体。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PersonalSubscriptionIT extends ItBase {

    private static final String FAKE_SECRET = "it-fake-channel-secret";
    private static final String V1 = "pv00000ms01"; // ¥30/3000 月付
    private static final String V2 = "pv00000ms02"; // ¥90/9000 月付（升级目标 A）
    private static final String V3 = "pv00000ms03"; // ¥150/15000 月付（升级目标 B）
    private static final String ONE_TIME = "pv00000ms0c"; // ¥10/1000 充值包

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    @Autowired com.uwork.server.billing.RenewalRetryJob renewalJob;
    @Autowired com.uwork.server.billing.SubscriptionExpiryJob expiryJob;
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
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000ms01',"
                        + " 'it-plan-personal-ms', 'personal', 'published')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, validity_days, status, published_at)"
                        + " VALUES (?, 'pl00000ms01', 1, 30, 'CNY', 'monthly', 3000, 30,"
                        + " 'published', NOW(6))",
                V1);
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, validity_days, status, published_at)"
                        + " VALUES (?, 'pl00000ms01', 2, 90, 'CNY', 'monthly', 9000, 30,"
                        + " 'published', NOW(6))",
                V2);
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, validity_days, status, published_at)"
                        + " VALUES (?, 'pl00000ms01', 3, 150, 'CNY', 'monthly', 15000, 30,"
                        + " 'published', NOW(6))",
                V3);
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, validity_days, status, published_at)"
                        + " VALUES (?, 'pl00000ms01', 4, 10, 'CNY', 'one_time', 1000, 365,"
                        + " 'published', NOW(6))",
                ONE_TIME);
        // 体验套餐种子（draft：仅试用转正式用例内发布，避免注册自动发放干扰其余基线）
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000ms0t',"
                        + " 'it-plan-trial-ms', 'trial', 'draft')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, validity_days, status) VALUES"
                        + " ('pv00000ms0t', 'pl00000ms0t', 1, 0, 'CNY', 'one_time', 100, 30, 'draft')");
    }

    // ===== 订阅卡/退订面：空态 404 → 购后订阅卡 → auto-renew 审计 → 退订保留权益 =====

    @Test
    void 订阅卡空态404_购后读取_autoRenew开关_退订保留权益() throws Exception {
        String token = newUser("t-d02-card@example.com");
        // 空态：无任何订阅行 → 404 SUBSCRIPTION_NOT_FOUND（§5.3 个人态空态码）
        mvc.perform(get("/api/v1/me/subscription").header("Authorization", bearer(token)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SUBSCRIPTION_NOT_FOUND"));
        String orderId = createdId(order(token, V1));
        pay(orderId);
        mvc.perform(get("/api/v1/me/subscription").header("Authorization", bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("active"))
                .andExpect(jsonPath("$.plan_version_id").value(V1))
                .andExpect(jsonPath("$.billing_cycle").value("monthly"))
                .andExpect(jsonPath("$.auto_renew").value(false))
                .andExpect(jsonPath("$.period_end").isNotEmpty());
        // auto-renew 开关：即时落库＋审计前后值
        mvc.perform(patch("/api/v1/me/subscription/auto-renew")
                        .header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.auto_renew").value(true));
        assertThat(jdbc.queryForObject(
                        "SELECT auto_renew FROM business_subscription WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        Integer.class,
                        accountId("t-d02-card@example.com")))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'subscription.auto_renew'",
                        Integer.class))
                .isEqualTo(1);
        // 退订＝关自动续费；status 仍 active 至 period_end（无退款路径）
        mvc.perform(post("/api/v1/me/subscription/cancel")
                        .header("Authorization", bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("cancel_requested"));
        String stateAfterCancel = jdbc.queryForObject(
                "SELECT status, auto_renew FROM business_subscription WHERE owner_type ="
                        + " 'account' AND owner_id = ?",
                (rs, i) -> rs.getString(1) + ":" + rs.getInt(2),
                accountId("t-d02-card@example.com"));
        assertThat(stateAfterCancel).isEqualTo("active:0");
        // 无在期订阅时 auto-renew/cancel → 404 SUBSCRIPTION_NOT_FOUND
        jdbc.update(
                "UPDATE business_subscription SET status = 'canceled' WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                accountId("t-d02-card@example.com"));
        mvc.perform(patch("/api/v1/me/subscription/auto-renew")
                        .header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled\":true}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SUBSCRIPTION_NOT_FOUND"));
        mvc.perform(post("/api/v1/me/subscription/cancel")
                        .header("Authorization", bearer(token)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SUBSCRIPTION_NOT_FOUND"));
        // canceled 行存续态：GET 返回最新行（渲染存续态与续费引导，§5.3 整改登记先例）
        mvc.perform(get("/api/v1/me/subscription").header("Authorization", bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("canceled"));
    }

    // ===== 升级差价 P-6：回调后立即生效（版本切换＋新批次＋旧批次不收回）=====

    @Test
    void 升级差价按天折算_回调后立即生效_旧批次保留() throws Exception {
        String token = newUser("t-d02-upg@example.com");
        String accountId = accountId("t-d02-upg@example.com");
        pay(createdId(order(token, V1)));
        // 剩余 20 天基底（公式输入运行时同口径核对，FulfillmentIT 先例）
        jdbc.update(
                "UPDATE business_subscription SET period_start = NOW(6) - INTERVAL 10 DAY,"
                        + " period_end = NOW(6) + INTERVAL 20 DAY WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                accountId);
        java.time.Instant orderedAt = java.time.Instant.now();
        MvcResult created = mvc.perform(order(token, V2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("upgrade"))
                .andReturn();
        // 剩余天数按库侧 period_end 与下单时刻实算（时钟敏感防护先例：RenewalRetryIT/
        // TrialConversionIT——库 NOW 与 JVM 时钟存在宿主差，写死 20 会在跨日窗口翻转 19）
        java.sql.Timestamp periodEnd = jdbc.queryForObject(
                "SELECT period_end FROM business_subscription WHERE owner_type = 'account'"
                        + " AND owner_id = ? ORDER BY period_start DESC LIMIT 1",
                java.sql.Timestamp.class,
                accountId);
        long remainingDays = java.time.temporal.ChronoUnit.DAYS.between(
                orderedAt, periodEnd.toInstant());
        assertThat(remainingDays).isBetween(19L, 20L); // 造数 20 天基底−跨日窗口容差
        BigDecimal expected = new BigDecimal("60")
                .multiply(BigDecimal.valueOf(remainingDays))
                .divide(BigDecimal.valueOf(30), 2, RoundingMode.HALF_UP); // (90−30)×剩余/30
        assertThat((Double) com.jayway.jsonpath.JsonPath.read(
                        created.getResponse().getContentAsString(), "$.amount"))
                .isEqualTo(expected.doubleValue()); // 40.0
        String upgradeId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        assertThat(jdbc.queryForObject(
                        "SELECT expected_subscription_revision FROM business_order WHERE id = ?",
                        Integer.class,
                        upgradeId))
                .isEqualTo(1);
        pay(upgradeId);
        // 立即生效：版本切换＋revision+1＋新批次 9000；旧批次 3000 不收回（D-03）
        var subscription = jdbc.queryForMap(
                "SELECT plan_version_id, revision, status FROM business_subscription WHERE"
                        + " owner_type = 'account' AND owner_id = ? AND status IN"
                        + " ('active','past_due')",
                accountId);
        assertThat(String.valueOf(subscription.get("plan_version_id"))).isEqualTo(V2);
        assertThat(((Number) subscription.get("revision")).intValue()).isEqualTo(2);
        List<BigDecimal> remainings = jdbc.query(
                "SELECT remaining FROM business_credit_lot WHERE owner_type = 'account' AND"
                        + " owner_id = ? ORDER BY remaining",
                (rs, i) -> rs.getBigDecimal(1),
                accountId);
        assertThat(remainings).hasSize(2);
        assertThat(remainings.get(0)).isEqualByComparingTo("3000");
        assertThat(remainings.get(1)).isEqualByComparingTo("9000");
    }

    // ===== M-8 计价时点（§5.3 2026-11-23 裁定）：下单仅预览，回调时点复算差额 =====

    /** 拖延数日后回调：复算一致 → 履约入账且订单金额回写复算值（不按预览值入账）。 */
    @Test
    void 升级下单金额仅预览_拖延回调复算一致按复算值入账() throws Exception {
        String token = newUser("t-d02-m8-ok@example.com");
        String accountId = accountId("t-d02-m8-ok@example.com");
        pay(createdId(order(token, V1)));
        seedRemainingWithGuard(accountId);
        // 下单＝预览：(90−30)×20/30=40.00（仅为预览不锁定，展示面同旧）
        MvcResult created = mvc.perform(order(token, V2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("upgrade"))
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        assertThat((Double) com.jayway.jsonpath.JsonPath.read(
                        created.getResponse().getContentAsString(), "$.amount"))
                .isEqualTo(40.0);
        // 拖延 5 日后支付：复算 (90−30)×15/30=30.00，实付与复算一致 → 履约
        delayFiveDays(accountId);
        payWithAmount(orderId, "30.00");
        assertThat(statusOf(orderId)).isEqualTo("paid");
        // 入账金额＝复算值（预览 40.00 不入账）＋复算审计留痕（资金显式）
        assertThat(jdbc.queryForObject(
                        "SELECT amount FROM business_order WHERE id = ?",
                        BigDecimal.class,
                        orderId))
                .isEqualByComparingTo("30.00");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'order.amount_reconciled'",
                        Integer.class))
                .isEqualTo(1);
        // 履约生效：版本切换＋revision+1＋新批次 9000（旧批次 3000 不收回，D-03）
        var subscription = jdbc.queryForMap(
                "SELECT plan_version_id, revision FROM business_subscription WHERE"
                        + " owner_type = 'account' AND owner_id = ? AND status IN"
                        + " ('active','past_due')",
                accountId);
        assertThat(String.valueOf(subscription.get("plan_version_id"))).isEqualTo(V2);
        assertThat(((Number) subscription.get("revision")).intValue()).isEqualTo(2);
        List<BigDecimal> remainings = jdbc.query(
                "SELECT remaining FROM business_credit_lot WHERE owner_type = 'account' AND"
                        + " owner_id = ? ORDER BY remaining",
                (rs, i) -> rs.getBigDecimal(1),
                accountId);
        assertThat(remainings).hasSize(2);
        assertThat(remainings.get(0)).isEqualByComparingTo("3000");
        assertThat(remainings.get(1)).isEqualByComparingTo("9000");
    }

    /** 拖延数日后金额不符（多收/少收两向）→ payment_conflict 不履约，原因携带复算应付与实付。 */
    @Test
    void 升级拖延回调金额不符_多收少收两向paymentConflict() throws Exception {
        // 多收向：按下单预览 40.00 支付，回调复算应付 30.00（剩余天数随拖延衰减）
        String overToken = newUser("t-d02-m8-over@example.com");
        String overAccount = accountId("t-d02-m8-over@example.com");
        pay(createdId(order(overToken, V1)));
        seedRemainingWithGuard(overAccount);
        String overId = createdId(order(overToken, V2));
        assertThat(jdbc.queryForObject(
                        "SELECT amount FROM business_order WHERE id = ?",
                        BigDecimal.class,
                        overId))
                .isEqualByComparingTo("40.00"); // 预览金额（渠道凭据按此收款）
        delayFiveDays(overAccount);
        payWithAmount(overId, "40.00");
        assertThat(statusOf(overId)).isEqualTo("payment_conflict");
        assertThat(jdbc.queryForObject(
                        "SELECT conflict_reason FROM business_order WHERE id = ?",
                        String.class,
                        overId))
                .contains("金额不符")
                .contains("复算应付=30.00")
                .contains("实付=40.00");
        // 不履约：订阅未切换/revision 不变/无新批次；paid_at 留痕（HAZARD-25 资金显式待人工）
        assertThat(jdbc.queryForObject(
                        "SELECT plan_version_id FROM business_subscription WHERE owner_type ="
                                + " 'account' AND owner_id = ? AND status IN ('active','past_due')",
                        String.class,
                        overAccount))
                .isEqualTo(V1);
        assertThat(jdbc.queryForObject(
                        "SELECT revision FROM business_subscription WHERE owner_type = 'account'"
                                + " AND owner_id = ? AND status IN ('active','past_due')",
                        Integer.class,
                        overAccount))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        Integer.class,
                        overAccount))
                .isEqualTo(1); // 仅首购批次，升级批次未发放
        assertThat(jdbc.queryForObject(
                        "SELECT paid_at IS NOT NULL AND fulfillment_at IS NULL FROM"
                                + " business_order WHERE id = ?",
                        Boolean.class,
                        overId))
                .isTrue();
        // 少收向：实付 25.00 < 复算 30.00 → 同置 payment_conflict（方向不放宽）
        String underToken = newUser("t-d02-m8-under@example.com");
        String underAccount = accountId("t-d02-m8-under@example.com");
        pay(createdId(order(underToken, V1)));
        seedRemainingWithGuard(underAccount);
        String underId = createdId(order(underToken, V2));
        delayFiveDays(underAccount);
        payWithAmount(underId, "25.00");
        assertThat(statusOf(underId)).isEqualTo("payment_conflict");
        assertThat(jdbc.queryForObject(
                        "SELECT conflict_reason FROM business_order WHERE id = ?",
                        String.class,
                        underId))
                .contains("复算应付=30.00")
                .contains("实付=25.00");
        assertThat(jdbc.queryForObject(
                        "SELECT plan_version_id FROM business_subscription WHERE owner_type ="
                                + " 'account' AND owner_id = ? AND status IN ('active','past_due')",
                        String.class,
                        underAccount))
                .isEqualTo(V1);
    }

    /** M-8 用例基底：剩余 20 天＋12 小时余量——floor 截断对毫秒级库/JVM 时钟差稳定（预览恒 40.00）。 */
    private void seedRemainingWithGuard(String accountId) {
        jdbc.update(
                "UPDATE business_subscription SET period_start = NOW(6) - INTERVAL 10 DAY,"
                        + " period_end = NOW(6) + INTERVAL 20 DAY + INTERVAL 12 HOUR WHERE"
                        + " owner_type = 'account' AND owner_id = ?",
                accountId);
    }

    /** M-8 拖延等价：period_end 回拨 5 日（剩余 20→15 天，复算应付 40.00→30.00）。 */
    private void delayFiveDays(String accountId) {
        jdbc.update(
                "UPDATE business_subscription SET period_start = period_start - INTERVAL 5 DAY,"
                        + " period_end = period_end - INTERVAL 5 DAY WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                accountId);
    }

    // ===== 试用转正式：同事务（试用行 canceled/auto_renew=0/revision+1；批次保留）=====

    @Test
    void 试用转正式同事务_试用行canceled_批次保留() throws Exception {
        jdbc.update("UPDATE business_plan_version SET status = 'published' WHERE id ="
                + " 'pv00000ms0t'");
        jdbc.update("UPDATE business_plan SET status = 'published' WHERE id = 'pl00000ms0t'");
        String token = newUser("t-d02-trial@example.com"); // 注册即发放（source='trial'）
        String accountId = accountId("t-d02-trial@example.com");
        String trialSubscriptionId = jdbc.queryForObject(
                "SELECT id FROM business_subscription WHERE owner_type = 'account' AND owner_id"
                        + " = ? AND status IN ('active','past_due')",
                String.class,
                accountId);
        assertThat(trialSubscriptionId).isNotNull();
        MvcResult created = mvc.perform(order(token, V1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order_type").value("first"))
                .andReturn();
        String orderId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        // 下单存试用订阅锚点＋expected_revision（§5.3）
        assertThat(jdbc.queryForObject(
                        "SELECT subscription_id FROM business_order WHERE id = ?", String.class,
                        orderId))
                .isEqualTo(trialSubscriptionId);
        assertThat(jdbc.queryForObject(
                        "SELECT expected_subscription_revision FROM business_order WHERE id = ?",
                        Integer.class,
                        orderId))
                .isEqualTo(1);
        pay(orderId);
        // 同事务转正式：试用行 canceled＋auto_renew=0＋revision+1；正式行 active（不撞唯一位）
        var trial = jdbc.queryForMap(
                "SELECT status, auto_renew, revision FROM business_subscription WHERE id = ?",
                trialSubscriptionId);
        assertThat(trial.get("status")).isEqualTo("canceled");
        assertThat(intOf(trial.get("auto_renew"))).isZero();
        assertThat(((Number) trial.get("revision")).intValue()).isEqualTo(2);
        var formal = jdbc.queryForMap(
                "SELECT status, plan_version_id FROM business_subscription WHERE owner_type ="
                        + " 'account' AND owner_id = ? AND status IN ('active','past_due')",
                accountId);
        assertThat(formal.get("status")).isEqualTo("active");
        assertThat(String.valueOf(formal.get("plan_version_id"))).isEqualTo(V1);
        // 批次保留：试用 100 不失效（D-03 独立 expires_at）＋首购 3000
        List<BigDecimal> remainings = jdbc.query(
                "SELECT remaining FROM business_credit_lot WHERE owner_type = 'account' AND"
                        + " owner_id = ? ORDER BY remaining",
                (rs, i) -> rs.getBigDecimal(1),
                accountId);
        assertThat(remainings).hasSize(2);
        assertThat(remainings.get(0)).isEqualByComparingTo("100");
        assertThat(remainings.get(1)).isEqualByComparingTo("3000");
        // 订阅卡读正式行
        mvc.perform(get("/api/v1/me/subscription").header("Authorization", bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("active"))
                .andExpect(jsonPath("$.plan_version_id").value(V1));
    }

    // ===== past_due：重试至多 3 次（同任务同口径参数化）→ 到期 canceled =====

    @Test
    void pastDue重试至多三次_到期canceled_批次独立() throws Exception {
        String token = newUser("t-d02-pd@example.com");
        String accountId = accountId("t-d02-pd@example.com");
        pay(createdId(order(token, V1)));
        String subscriptionId = jdbc.queryForObject(
                "SELECT id FROM business_subscription WHERE owner_type = 'account' AND owner_id"
                        + " = ? AND status IN ('active','past_due')",
                String.class,
                accountId);
        jdbc.update(
                "UPDATE business_subscription SET auto_renew = 1, period_end = NOW(6) +"
                        + " INTERVAL 2 DAY WHERE id = ?",
                subscriptionId);
        java.sql.Timestamp periodEnd = jdbc.queryForObject(
                "SELECT period_end FROM business_subscription WHERE id = ?",
                java.sql.Timestamp.class,
                subscriptionId);
        Instant base = periodEnd.toInstant().minusSeconds(4 * 86400);
        for (int day = 1; day <= 3; day++) {
            Instant now = base.plusSeconds(day * 86400L); // periodEnd−3d/−2d/−1d，均在窗口内
            assertThat(renewalJob.scanRenewals(now)).isEqualTo(1);
            String orderId = onlyRenewalOrderId(subscriptionId);
            callback(orderId, false); // 渠道扣款失败
            assertThat(jdbc.queryForObject(
                            "SELECT status FROM business_subscription WHERE id = ?",
                            String.class,
                            subscriptionId))
                    .isEqualTo("past_due"); // 仍在已付费周期
        }
        assertThat(renewalOrderCount(subscriptionId)).isEqualTo(3);
        // 第 4 日（仍在窗口内）：上限后不再建（无风暴）
        assertThat(renewalJob.scanRenewals(base.plusSeconds(4 * 86400L).minusSeconds(3600)))
                .isZero();
        // 到期未续 → canceled＋auto_renew=0（P-7 到期即停）
        assertThat(expiryJob.expireDue(periodEnd.toInstant().plusSeconds(3600))).isEqualTo(1);
        var subscription = jdbc.queryForMap(
                "SELECT status, auto_renew, revision FROM business_subscription WHERE id = ?",
                subscriptionId);
        assertThat(subscription.get("status")).isEqualTo("canceled");
        assertThat(intOf(subscription.get("auto_renew"))).isZero();
        assertThat(((Number) subscription.get("revision")).intValue())
                .isGreaterThanOrEqualTo(2);
        // 已购批次独立有效（D-03）
        assertThat(jdbc.queryForObject(
                        "SELECT SUM(remaining) FROM business_credit_lot WHERE owner_type ="
                                + " 'account' AND owner_id = ?",
                        BigDecimal.class,
                        accountId))
                .isEqualByComparingTo("3000");
    }

    // ===== 并发升级：两笔已付款 revision 匹配仅一笔生效，另一笔 payment_conflict =====

    @Test
    void 并发升级两笔已付款_仅一笔生效另一paymentConflict() throws Exception {
        String token = newUser("t-d02-race@example.com");
        String accountId = accountId("t-d02-race@example.com");
        pay(createdId(order(token, V1)));
        String firstId = createdId(order(token, V2));
        String secondId = createdId(order(token, V3)); // 不同目标版本→不同业务键→两笔未决单
        pay(firstId);
        pay(secondId); // revision 已 +1 → revision_mismatch
        assertThat(statusOf(firstId)).isEqualTo("paid");
        assertThat(statusOf(secondId)).isEqualTo("payment_conflict");
        assertThat(jdbc.queryForObject(
                        "SELECT conflict_reason FROM business_order WHERE id = ?", String.class,
                        secondId))
                .contains("revision_mismatch");
        // 批次不重复发：仅第一笔的 v2 批次＋首购批次
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(2);
        assertThat(jdbc.queryForObject(
                        "SELECT plan_version_id FROM business_subscription WHERE owner_type ="
                                + " 'account' AND owner_id = ? AND status IN ('active','past_due')",
                        String.class,
                        accountId))
                .isEqualTo(V2);
    }

    // ===== 无降级入口：低价版本拒（服务端无降级订单类型）；one_time 无升降级 =====

    @Test
    void 无降级入口_低价版本拒_服务端无降级订单类型_oneTime无升降级() throws Exception {
        String token = newUser("t-d02-down@example.com");
        String accountId = accountId("t-d02-down@example.com");
        pay(createdId(order(token, V2))); // v2 ¥90 在期
        // 低价 v1（¥30）→ 降级不受理（引导关自动续费→到期重购；P-6 差价须为正）
        mvc.perform(order(token, V1))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORDER_INVALID_STATE"));
        // 服务端无降级订单类型：order_type 枚举不含 downgrade（CHECK 约束）
        String checkClause = jdbc.queryForObject(
                "SELECT CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS"
                        + " WHERE CONSTRAINT_SCHEMA = DATABASE() AND CHECK_CLAUSE LIKE"
                        + " '%order_type%'",
                String.class);
        assertThat(checkClause).doesNotContain("downgrade");
        // one_time 充值包无升降级：恒 first（只发批次不动订阅）
        assertThat((String) com.jayway.jsonpath.JsonPath.read(
                        mvc.perform(order(token, ONE_TIME))
                                .andReturn()
                                .getResponse()
                                .getContentAsString(),
                        "$.order_type"))
                .isEqualTo("first");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_subscription WHERE owner_type = 'account'"
                                + " AND owner_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(1);
    }

    // ===== 订阅有效余额零仍拒新调用（余额是硬边界，订阅状态不放宽）=====

    @Test
    void 订阅有效余额零仍拒新调用() throws Exception {
        String token = newUser("t-d02-zero@example.com");
        String accountId = accountId("t-d02-zero@example.com");
        pay(createdId(order(token, V1))); // 订阅 active
        jdbc.update("UPDATE business_credit_lot SET remaining = 0 WHERE owner_type = 'account'"
                + " AND owner_id = ?",
                accountId); // 余额归零（批次保留、状态不变）
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider,"
                        + " cache_in_prompt_tokens, rate_version, input_credits_per_ktok,"
                        + " output_credits_per_ktok, cache_read_credits_per_ktok,"
                        + " cache_write_credits_per_ktok, min_charge_credits, effective_from)"
                        + " VALUES ('prc000ms0g', 'model-a', 'deepseek', 0, 1, 1.7, 5.1, 0.17,"
                        + " 2.0, 0.1, '2026-01-01 00:00:00')");
        registerDevice(token);
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"rep-ms-zero\",\"space_id\":\"spc000ms0001\","
                                + "\"model_id\":\"model-a\"}"))
                .andExpect(status().isOk()); // 预检登记（准入在守卫）
        assertThatThrownBy(() -> guard.admitCall("rep-ms-zero", "req-ms-zero-1"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_INSUFFICIENT_CREDIT")); // 402 语义码
        // 订阅仍 active：余额是硬边界，不因订阅状态放宽
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_subscription WHERE owner_type = 'account'"
                                + " AND owner_id = ? AND status IN ('active','past_due')",
                        String.class,
                        accountId))
                .isEqualTo("active");
    }

    // ===== 装配助手 =====

    private String newUser(String email) throws Exception {
        return ItAccounts.registerUser(mvc, mailBox, jdbc, email);
    }

    private String bearer(String token) {
        return ItAccounts.bearer(token);
    }

    private String accountId(String email) {
        return jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
    }

    /** TINYINT(1) 在 queryForMap 下映射 Boolean、显式类型下映射 Number——统一取整。 */
    private static int intOf(Object value) {
        if (value instanceof Boolean b) {
            return b ? 1 : 0;
        }
        return ((Number) value).intValue();
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder order(
            String token, String planVersionId) {
        return post("/api/v1/orders")
                .header("Authorization", bearer(token))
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

    private String statusOf(String orderId) {
        return jdbc.queryForObject(
                "SELECT status FROM business_order WHERE id = ?", String.class, orderId);
    }

    private int renewalOrderCount(String subscriptionId) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_order WHERE subscription_id = ? AND order_type ="
                        + " 'renewal'",
                Integer.class,
                subscriptionId);
        return count == null ? 0 : count;
    }

    private String onlyRenewalOrderId(String subscriptionId) {
        List<String> ids = jdbc.queryForList(
                "SELECT id FROM business_order WHERE subscription_id = ? AND order_type ="
                        + " 'renewal' ORDER BY created_at DESC",
                String.class,
                subscriptionId);
        assertThat(ids).isNotEmpty();
        return ids.get(0);
    }

    /** 驱动 fake 渠道回调（成功/失败）。 */
    private void callback(String orderId, boolean success) throws Exception {
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        String amount = String.valueOf(
                jdbc.queryForObject(
                        "SELECT amount FROM business_order WHERE id = ?",
                        BigDecimal.class,
                        orderId));
        String body = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":"
                + (success ? "\"SUCCESS\"" : "\"FAIL\"") + ",\"amount\":\"" + amount + "\"}";
        mvc.perform(post("/api/v1/payments/callback/fake")
                        .header("X-Fake-Signature", sign(body))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());
    }

    private void pay(String orderId) throws Exception {
        callback(orderId, true);
    }

    /** 驱动 fake 渠道成功回调（显式实付金额——M-8 复算用例按复算值/陈旧预览值构造）。 */
    private void payWithAmount(String orderId, String amount) throws Exception {
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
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
        java.security.KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"ms-dev\",\"platform\":\"darwin\",\"public_key\":\""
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
