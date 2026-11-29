package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.billing.service.RenewalRetryJob;
import com.uwork.server.commerce.billing.service.SubscriptionExpiryJob;
import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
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

/**
 * 催缴重试任务（计划 T09：催缴-1~7；US-ENT-16 P-7；HAZARD-24）。IT 直调方法＋固定时钟
 * （P-6：不依赖调度触发）；Fake 渠道驱动成功/失败回调。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class RenewalRetryIT extends ItBase {

    private static final String ORG_ID = "org00000t18";
    private static final String FAKE_SECRET = "it-fake-channel-secret";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired com.uwork.server.commerce.billing.service.RenewalRetryJob renewalJob;
    @Autowired com.uwork.server.commerce.billing.service.SubscriptionExpiryJob expiryJob;

    private String ownerToken;
    private String subscriptionId;
    private Instant periodEnd;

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
        mailBox.clear(); // dev 信箱跨用例累积隔离（本类按组织级短语计数）
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-r9-owner@example.com", 3);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-r9-owner@example.com");
        subscriptionId = jdbc.queryForObject(
                "SELECT id FROM business_subscription WHERE owner_type = 'organization' AND"
                        + " owner_id = ?",
                String.class,
                ORG_ID);
        jdbc.update(
                "UPDATE business_subscription SET auto_renew = 1, period_end = NOW(6) +"
                        + " INTERVAL 2 DAY WHERE id = ?",
                subscriptionId);
        periodEnd = jdbc.queryForObject(
                "SELECT period_end FROM business_subscription WHERE id = ?",
                java.sql.Timestamp.class,
                subscriptionId).toInstant();
    }

    // ===== 催缴-1：3 天窗口逐日扫描——每日至多一笔、先落库再调渠道 =====

    @Test
    void 三天窗口逐日扫描每日至多一笔() {
        Instant day1 = periodEnd.minusSeconds(3 * 86400); // 进入 3 天窗口
        int created = renewalJob.scanRenewals(day1);
        assertThat(created).isEqualTo(1);
        Map<String, Object> order = onlyRenewalOrder();
        assertThat(order.get("status")).isEqualTo("created"); // 先落库
        assertThat(order.get("out_trade_no")).isNotNull(); // 渠道单号已生成（再调渠道）
        assertThat(((Number) order.get("expected_subscription_revision")).intValue()).isEqualTo(1);
        // 同日再扫：不重复（uq_order_renewal_day＋业务键）
        assertThat(renewalJob.scanRenewals(day1.plusSeconds(3600))).isZero();
        assertThat(renewalOrderCount()).isEqualTo(1);
    }

    // ===== 催缴-2：连续失败至上限——每周期至多 3 次、无风暴无漏（HAZARD-24 红验）=====

    @Test
    void 连续失败至上限每周期三次第四日不再建单() throws Exception {
        Instant base = periodEnd.minusSeconds(4 * 86400); // 次日起逐日推进
        for (int day = 0; day < 3; day++) {
            Instant now = base.plusSeconds((day + 1) * 86400L);
            assertThat(renewalJob.scanRenewals(now)).isEqualTo(1);
            String orderId = onlyRenewalOrder().get("id").toString();
            callback(orderId, false); // 渠道扣款失败
            assertThat(orderStatus(orderId)).isEqualTo("closed");
            assertThat(jdbc.queryForObject(
                            "SELECT status FROM business_subscription WHERE id = ?",
                            String.class,
                            subscriptionId))
                    .isEqualTo("past_due"); // 仍在已付费周期
        }
        assertThat(renewalOrderCount()).isEqualTo(3);
        // 第 4 日：上限后不再创建（无风暴）；到期前不再漏发以外的多余尝试
        Instant day4 = base.plusSeconds(4 * 86400L);
        assertThat(renewalJob.scanRenewals(day4)).isZero();
        assertThat(renewalOrderCount()).isEqualTo(3);
        // 催缴通知随尝试（每周期 ≤3 封，owner 一人一封/次；文案为控制台引导，见整改 T05③）
        long notices = mailBox.bodies().stream()
                .filter(b -> b != null && b.contains("续费") && b.contains(ORG_ID))
                .count();
        assertThat(notices).isEqualTo(3); // 每尝试恰一封（建单通知；回调失败不重复发信）
    }

    // ===== 催缴-3：past_due 次日重试→成功——新订单记最新 revision、恢复 active、批次一次 =====

    @Test
    void pastDue次日重试成功恢复active顺延周期批次一次() throws Exception {
        Instant day1 = periodEnd.minusSeconds(2 * 86400);
        assertThat(renewalJob.scanRenewals(day1)).isEqualTo(1);
        String firstOrderId = onlyRenewalOrder().get("id").toString();
        int revisionAfterFailure = callback(firstOrderId, false);
        assertThat(revisionAfterFailure).isEqualTo(2); // past_due revision+1
        // 次日重试：新订单 expected=最新 revision 2
        Instant day2 = day1.plusSeconds(86400);
        assertThat(renewalJob.scanRenewals(day2)).isEqualTo(1);
        Map<String, Object> second = onlyRenewalOrder("created");
        assertThat(((Number) second.get("expected_subscription_revision")).intValue()).isEqualTo(2);
        callback(second.get("id").toString(), true);
        Map<String, Object> subscription = jdbc.queryForMap(
                "SELECT status, revision, period_end FROM business_subscription WHERE id = ?",
                subscriptionId);
        assertThat(subscription.get("status")).isEqualTo("active");
        assertThat(((Number) subscription.get("revision")).intValue()).isEqualTo(3);
        java.sql.Timestamp newEnd = (java.sql.Timestamp) subscription.get("period_end");
        assertThat(newEnd.toInstant()).isAfter(periodEnd); // 顺延周期
        // 批次一次（续费版本 credits=0 基线 → 零额批次不落行；以审计与订单幂等替代断言）
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'subscription.fulfilled' AND metadata LIKE '%renewal%'",
                        Integer.class))
                .isEqualTo(1);
    }

    // ===== 整改 T05（F-06；P-R6）：超时关单＋渠道失败重试＋文案引导控制台 =====

    /** F-06 红验①：连续 3 日未回调 → 在途单逐日超时关闭并新建当日单（现状第二日起被在途单挡住）。 */
    @Test
    void 连续三日未支付在途单超时关闭并逐日新建() {
        Instant base = periodEnd.minusSeconds(4 * 86400); // 逐日推进（均在 3 天窗口内）
        for (int day = 1; day <= 3; day++) {
            Instant now = base.plusSeconds(day * 86400L);
            assertThat(renewalJob.scanRenewals(now)).isEqualTo(1);
            assertThat(renewalOrderCount()).isEqualTo(day);
        }
        // 前两笔已超时关闭、仅第三笔在途；上限后不再新建
        assertThat(renewalOrderCount("created")).isEqualTo(1);
        assertThat(renewalOrderCount("closed")).isEqualTo(2);
        assertThat(renewalJob.scanRenewals(base.plusSeconds(4 * 86400L))).isZero();
        assertThat(renewalOrderCount()).isEqualTo(3);
    }

    /** 整改 T05②（行为锁）：渠道明确失败 → 建单落库后 closed（无渠道孤儿在途单）、下日可重试。 */
    @Test
    void 渠道明确失败订单closed无孤儿单下日可重试() throws Exception {
        String previous = System.getProperty("uwork.payment.channel");
        System.setProperty("uwork.payment.channel", "wechat"); // 无钥 → 渠道明确失败
        int revisionBefore = revisionOf();
        Instant day1 = periodEnd.minusSeconds(3 * 86400).plusSeconds(3600);
        try {
            assertThat(renewalJob.scanRenewals(day1)).isZero(); // 渠道失败不冒充创建成功
            assertThat(renewalOrderCount("created")).isZero(); // 无孤儿在途单
            assertThat(renewalOrderCount("closed")).isEqualTo(1);
            assertThat(revisionOf()).isEqualTo(revisionBefore + 1); // past_due＋revision+1
        } finally {
            if (previous == null) {
                System.clearProperty("uwork.payment.channel");
            } else {
                System.setProperty("uwork.payment.channel", previous);
            }
        }
        // 下日（渠道恢复）可重试：新建当日单 created
        Instant day2 = day1.plusSeconds(86400);
        assertThat(renewalJob.scanRenewals(day2)).isEqualTo(1);
        assertThat(renewalOrderCount("created")).isEqualTo(1);
        assertThat(renewalOrderCount()).isEqualTo(2);
        // 失败通知同样引导控制台完成支付（P-R6）
        assertThat(mailBox.bodies().stream()
                        .filter(b -> b != null && b.contains("请到控制台完成支付"))
                        .count())
                .isGreaterThanOrEqualTo(1);
    }

    /** F-06 红验③：催缴通知引导「请到控制台完成支付」，不宣称已自动扣款（P-R6；文案断言）。 */
    @Test
    void 催缴通知引导控制台完成支付不宣称已扣款() {
        Instant now = periodEnd.minusSeconds(2 * 86400);
        assertThat(renewalJob.scanRenewals(now)).isEqualTo(1);
        assertThat(mailBox.bodies().stream()
                        .filter(b -> b != null && b.contains("请到控制台完成支付"))
                        .count())
                .isEqualTo(1); // 建单通知恰一封且含控制台引导
        assertThat(mailBox.bodies().stream()
                        .filter(b -> b != null && b.contains("已发起自动续费扣款"))
                        .count())
                .isZero(); // 不宣称已扣款
    }

    // ===== 催缴-4：到期未续——canceled＋auto_renew=0＋revision+1；批次独立有效 =====

    @Test
    void 到期未续canceled_批次独立有效() {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, status, expires_at, rate_snapshot) VALUES"
                        + " ('lot00000r901', 'organization', ?, 'purchase', 800, 800, 'active',"
                        + " NOW(6) + INTERVAL 200 DAY, '{}')",
                ORG_ID);
        jdbc.update("UPDATE business_subscription SET auto_renew = 0 WHERE id = ?", subscriptionId);
        assertThat(expiryJob.expireDue(periodEnd.plusSeconds(3600))).isEqualTo(1);
        Map<String, Object> subscription = jdbc.queryForMap(
                "SELECT status, auto_renew, revision FROM business_subscription WHERE id = ?",
                subscriptionId);
        assertThat(subscription.get("status")).isEqualTo("canceled");
        assertThat(Boolean.TRUE.equals(subscription.get("auto_renew"))
                || (subscription.get("auto_renew") instanceof Number n && n.intValue() != 0))
                .isFalse();
        assertThat(((Number) subscription.get("revision")).intValue()).isEqualTo(2);
        // 已购批次独立有效（D-03）
        assertThat(jdbc.queryForObject(
                        "SELECT remaining FROM business_credit_lot WHERE id = 'lot00000r901'",
                        java.math.BigDecimal.class))
                .isEqualByComparingTo("800");
    }

    // ===== 催缴-5：退订与迟到成功交错——不恢复 auto_renew、迟到成功转 payment_conflict =====

    @Test
    void 退订后停止扣款_迟到成功转paymentConflict() throws Exception {
        Instant day1 = periodEnd.minusSeconds(2 * 86400);
        assertThat(renewalJob.scanRenewals(day1)).isEqualTo(1);
        String orderId = onlyRenewalOrder().get("id").toString();
        // 退订（窗口内关自动续费）
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(
                        "/api/v1/organizations/" + ORG_ID + "/subscription/cancel")
                        .header("Authorization", ItAccounts.bearer(ownerToken)))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .status().isOk());
        // 锁内复验：退订后不再建新尝试
        assertThat(renewalJob.scanRenewals(day1.plusSeconds(86400))).isZero();
        // 在途订单迟到成功（到期已翻转 canceled）：revision 不匹配 → payment_conflict
        expiryJob.expireDue(periodEnd.plusSeconds(3600));
        callback(orderId, true);
        assertThat(orderStatus(orderId)).isEqualTo("payment_conflict");
        assertThat(jdbc.queryForObject(
                        "SELECT auto_renew FROM business_subscription WHERE id = ?",
                        Integer.class,
                        subscriptionId))
                .isZero(); // 不恢复 auto_renew
    }

    // ===== 催缴-6：双实例并发扫描——SKIP LOCKED 领取、同工作项仅一实例处理 =====

    @Test
    void 双实例并发扫描仅一笔当日尝试() throws Exception {
        Instant now = periodEnd.minusSeconds(2 * 86400);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger created = new AtomicInteger();
        try {
            List<Future<Boolean>> futures = List.of(
                    pool.submit(() -> {
                        start.await();
                        return renewalJob.scanRenewals(now) > 0;
                    }),
                    pool.submit(() -> {
                        start.await();
                        return renewalJob.scanRenewals(now) > 0;
                    }));
            start.countDown();
            for (Future<Boolean> future : futures) {
                if (future.get(30, TimeUnit.SECONDS)) {
                    created.incrementAndGet();
                }
            }
        } finally {
            pool.shutdownNow();
        }
        assertThat(created.get()).isEqualTo(1); // 恰一实例领取
        assertThat(renewalOrderCount()).isEqualTo(1);
    }

    // ===== 催缴-7：到期提醒 7/1 天各一封、幂等不重发、与催缴计数互不挤占 =====

    @Test
    void 到期提醒七天一天各一封幂等且独立计数() {
        jdbc.update("UPDATE business_subscription SET auto_renew = 0 WHERE id = ?", subscriptionId);
        // 7 天时点：窗口命中
        Instant at7 = periodEnd.minusSeconds(7 * 86400).plusSeconds(3600);
        assertThat(renewalJob.sendExpiryReminders(at7)).isEqualTo(1);
        // 同时点重扫：幂等不重发
        assertThat(renewalJob.sendExpiryReminders(at7.plusSeconds(3600))).isZero();
        // 1 天时点：另一封
        Instant at1 = periodEnd.minusSeconds(86400).plusSeconds(3600);
        assertThat(renewalJob.sendExpiryReminders(at1)).isEqualTo(1);
        long reminders = mailBox.bodies().stream()
                .filter(b -> b != null && b.contains("内到期") && b.contains(subscriptionId))
                .count();
        assertThat(reminders).isEqualTo(2); // 7 天＋1 天各一封（owner 单收件人）
        // 与催缴通知互不挤占：催缴通道计数不含提醒
        long dunning = mailBox.bodies().stream()
                .filter(b -> b != null && b.contains("续费催缴"))
                .count();
        assertThat(dunning).isZero();
    }

    @Test
    void 禁用套餐每周期只通知一次且重复扫描不再bump() {
        String planId = ItPlans.snapshotPlanId(jdbc, "organization", ORG_ID);
        jdbc.update("UPDATE business_plan SET status = 'disabled' WHERE id = ?", planId);
        mailBox.clear();
        int revisionBefore = revisionOf();
        Instant now = periodEnd.minusSeconds(2 * 86400);

        assertThat(renewalJob.scanRenewals(now)).isZero();
        assertThat(renewalJob.scanRenewals(now.plusSeconds(3600))).isZero();
        assertThat(revisionOf()).isEqualTo(revisionBefore + 1);
        assertThat(mailBox.bodies().stream()
                .filter(body -> body != null && body.contains("当前套餐已下架"))
                .count()).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                        + " 'subscription.renewal_blocked' AND metadata LIKE ?", Integer.class,
                "%\"" + subscriptionId + "\"%"))
                .isEqualTo(1);

        jdbc.update("UPDATE business_subscription SET auto_renew = 0 WHERE id = ?", subscriptionId);
        assertThat(renewalJob.scanRenewals(now.plusSeconds(7200))).isZero();
        assertThat(revisionOf()).isEqualTo(revisionBefore + 1);
    }

    @Test
    void 自动续费拒绝一次性周期或主体不匹配快照() {
        ItPlans.insertPlan(jdbc, "pl00000r9c1", "organization", new java.math.BigDecimal("10"),
                "one_time", new java.math.BigDecimal("1000"), java.math.BigDecimal.ZERO, 30, 3,
                "active");
        ItPlans.insertPlan(jdbc, "pl00000r9p1", "personal", new java.math.BigDecimal("10"),
                "monthly", new java.math.BigDecimal("1000"), java.math.BigDecimal.ZERO, 30, null,
                "active");
        int revisionBefore = revisionOf();
        for (int index = 0; index < 2; index++) {
            String planId = index == 0 ? "pl00000r9c1" : "pl00000r9p1";
            String snapshotId = ItPlans.insertSnapshot(jdbc, "ps00000r90" + index, planId);
            jdbc.update("UPDATE business_subscription SET plan_snapshot_id = ? WHERE id = ?",
                    snapshotId, subscriptionId);
            assertThat(renewalJob.scanRenewals(periodEnd.minusSeconds(2 * 86400))).isZero();
            assertThat(renewalOrderCount()).isZero();
            assertThat(revisionOf()).isEqualTo(revisionBefore);
        }
    }

    // ===== 装配助手 =====

    private int renewalOrderCount() {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_order WHERE subscription_id = ? AND order_type ="
                        + " 'renewal'",
                Integer.class,
                subscriptionId);
        return count == null ? 0 : count;
    }

    /** 续费订单计数（按状态过滤；整改 T05 超时关闭/渠道失败断言用）。 */
    private int renewalOrderCount(String status) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_order WHERE subscription_id = ? AND order_type ="
                        + " 'renewal' AND status = ?",
                Integer.class,
                subscriptionId,
                status);
        return count == null ? 0 : count;
    }

    private int revisionOf() {
        Integer revision = jdbc.queryForObject(
                "SELECT revision FROM business_subscription WHERE id = ?",
                Integer.class,
                subscriptionId);
        return revision == null ? 0 : revision;
    }

    private Map<String, Object> onlyRenewalOrder() {
        return onlyRenewalOrder(null);
    }

    private Map<String, Object> onlyRenewalOrder(String status) {
        List<Map<String, Object>> rows = status == null
                ? jdbc.queryForList(
                        "SELECT * FROM business_order WHERE subscription_id = ? AND order_type ="
                                + " 'renewal' ORDER BY created_at DESC",
                        subscriptionId)
                : jdbc.queryForList(
                        "SELECT * FROM business_order WHERE subscription_id = ? AND order_type ="
                                + " 'renewal' AND status = ? ORDER BY created_at DESC",
                        subscriptionId,
                        status);
        assertThat(rows).isNotEmpty();
        return rows.get(0);
    }

    private String orderStatus(String orderId) {
        return jdbc.queryForObject(
                "SELECT status FROM business_order WHERE id = ?", String.class, orderId);
    }

    /** 驱动回调（成功/失败）；返回回调后订阅 revision。 */
    private int callback(String orderId, boolean success) throws Exception {
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        String amount = String.valueOf(jdbc.queryForObject(
                "SELECT amount FROM business_order WHERE id = ?", java.math.BigDecimal.class,
                orderId));
        String body = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":"
                + (success ? "\"SUCCESS\"" : "\"FAIL\"") + ",\"amount\":\"" + amount + "\"}";
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(
                        "/api/v1/payments/callback/fake")
                        .header("X-Fake-Signature", sign(body))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .status().isOk());
        return jdbc.queryForObject(
                "SELECT revision FROM business_subscription WHERE id = ?", Integer.class,
                subscriptionId);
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
