package com.uwork.server.billing;

import com.uwork.server.mail.MailMessage;
import com.uwork.server.payment.PaymentChannel;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import java.math.BigDecimal;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 催缴重试任务（计划 T09；US-ENT-16 P-7；§5.12/§5.9；HAZARD-24）：
 * 到期前 3 天窗口逐日扫描（auto_renew=1 且 active/past_due），每周期至多 3 次尝试
 * （按全部已创建尝试计数，含进行中/成功）、UTC 每日至多一笔（uq_order_renewal_day＋业务键）；
 * 先落库再调渠道；SKIP LOCKED 领取防双实例重复；催缴通知随尝试（每周期 ≤3 封）；
 * 到期提醒 7/1 天独立计数（US-CLI-47 口径）。IT 直调方法（now 参数注入），不依赖调度触发。
 */
@Component
public class RenewalRetryJob {

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final DateTimeFormatter TRADE_NO_TIME =
            DateTimeFormatter.ofPattern("yyyyMMddHHmmss").withZone(ZoneOffset.UTC);
    static final int MAX_ATTEMPTS_PER_CYCLE = 3;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final BillingSubjectRepository subjects;
    private final List<PaymentChannel> channels;
    private final com.uwork.server.mail.MailConfigService mail;
    private final ClockHolder clock;
    private final org.springframework.core.env.Environment environment;

    public RenewalRetryJob(
            JdbcTemplate jdbc,
            TransactionTemplate tx,
            BillingSubjectRepository subjects,
            List<PaymentChannel> channels,
            com.uwork.server.mail.MailConfigService mail,
            ClockHolder clock,
            org.springframework.core.env.Environment environment) {
        this.jdbc = jdbc;
        this.tx = tx;
        this.subjects = subjects;
        this.channels = channels;
        this.mail = mail;
        this.clock = clock;
        this.environment = environment;
    }

    /** 调度入口（每小时 ：40 UTC 窗口扫描；P-6）。 */
    @Scheduled(cron = "0 40 * * * *", zone = "UTC")
    public void scheduledRenewalScan() {
        scanRenewals(clock.now());
        sendExpiryReminders(clock.now());
    }

    /**
     * 催缴扫描（§5.12）：候选→逐主体 SKIP LOCKED 领取→锁内复验（auto_renew/状态/窗口/
     * 尝试计数/当日一笔/在途订单）→先落库再调渠道→通知。返回创建的尝试数。
     */
    public int scanRenewals(Instant now) {
        List<String> candidates = jdbc.query(
                "SELECT s.id FROM business_subscription s WHERE s.owner_type = 'organization'"
                        + " AND s.auto_renew = 1 AND s.status IN ('active','past_due')"
                        + " AND s.period_end > ? AND s.period_end <= ?",
                (rs, i) -> rs.getString(1),
                Timestamp.from(now),
                Timestamp.from(now.plus(Duration.ofDays(3))));
        int created = 0;
        for (String subscriptionId : candidates) {
            if (tryCreateAttempt(subscriptionId, now) != null) {
                created++;
            }
        }
        return created;
    }

    /** 单订阅尝试创建（SKIP LOCKED 领取；返回订单 ID 或 null＝未创建）。 */
    private String tryCreateAttempt(String subscriptionId, Instant now) {
        String ownerId = ownerIdOf(subscriptionId);
        if (ownerId != null) {
            subjects.ensure("organization", ownerId); // 首触初始化在锁外（T07 F19 先例）
        }
        return tx.execute(status -> {
            List<Map<String, Object>> locked = jdbc.queryForList(
                    "SELECT id, owner_id, plan_version_id, status, auto_renew, period_end,"
                            + " revision FROM business_subscription WHERE id = ?"
                            + " FOR UPDATE SKIP LOCKED",
                    subscriptionId);
            if (locked.isEmpty()) {
                return null; // 被其他实例领取
            }
            Map<String, Object> subscription = locked.get(0);
            // 锁内复验：不能用扫描快照绕过退订/终态（§5.12）
            Object autoRenew = subscription.get("auto_renew");
            boolean renewOn = Boolean.TRUE.equals(autoRenew)
                    || (autoRenew instanceof Number n && n.intValue() == 1);
            if (!renewOn
                    || !("active".equals(subscription.get("status"))
                            || "past_due".equals(subscription.get("status")))) {
                return null;
            }
            Timestamp periodEnd = (Timestamp) subscription.get("period_end");
            if (periodEnd.toInstant().isBefore(now)
                    || periodEnd.toInstant().isAfter(now.plus(Duration.ofDays(3)))) {
                return null;
            }
            // 每周期至多 3 次：按全部已创建尝试计数（含进行中/成功/失败）
            Integer attempts = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_order WHERE subscription_id = ?"
                            + " AND renewal_period_end = ? AND order_type = 'renewal'",
                    Integer.class,
                    subscriptionId,
                    periodEnd);
            if (attempts != null && attempts >= MAX_ATTEMPTS_PER_CYCLE) {
                return null;
            }
            // 在途订单未确认前不建下一尝试（防延迟成功与重试双扣）
            Integer inFlight = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_order WHERE subscription_id = ?"
                            + " AND renewal_period_end = ? AND order_type = 'renewal'"
                            + " AND status = 'created'",
                    Integer.class,
                    subscriptionId,
                    periodEnd);
            if (inFlight != null && inFlight > 0) {
                return null;
            }
            LocalDate attemptDate = now.atZone(ZoneOffset.UTC).toLocalDate();
            // 每日一笔：uq_order_renewal_day 兜底＋显式预检
            Integer todayCount = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_order WHERE subscription_id = ?"
                            + " AND renewal_period_end = ? AND renewal_attempt_date = ?",
                    Integer.class,
                    subscriptionId,
                    periodEnd,
                    java.sql.Date.valueOf(attemptDate));
            if (todayCount != null && todayCount > 0) {
                return null;
            }
            // 先落库（expected_revision=锁内当前值）再调渠道 SDK
            Map<String, Object> version = jdbc.queryForMap(
                    "SELECT id, price, currency FROM business_plan_version WHERE id = ?",
                    subscription.get("plan_version_id"));
            String orderId = ShortId.next();
            String outTradeNo = "UW" + TRADE_NO_TIME.format(now)
                    + "%06d".formatted(RANDOM.nextInt(1_000_000));
            jdbc.update(
                    "INSERT INTO business_order (id, owner_type, owner_id, plan_version_id,"
                            + " out_trade_no, amount, currency, status, order_type,"
                            + " subscription_id, expected_subscription_revision, business_key,"
                            + " purchase_context, renewal_period_end, renewal_attempt_date)"
                            + " VALUES (?, 'organization', ?, ?, ?, ?, ?, 'created', 'renewal',"
                            + " ?, ?, ?, ?, ?, ?)",
                    orderId,
                    subscription.get("owner_id"),
                    subscription.get("plan_version_id"),
                    outTradeNo,
                    (BigDecimal) version.get("price"),
                    version.get("currency") == null ? "CNY" : version.get("currency"),
                    subscriptionId,
                    ((Number) subscription.get("revision")).intValue(),
                    "renewal:" + subscriptionId + ":" + periodEnd.toInstant().getEpochSecond()
                            + ":" + attemptDate,
                    "{\"purchaser_account_id\":\"renewal-job\",\"organization_id\":"
                            + "\"" + subscription.get("owner_id") + "\",\"channel\":\"auto_renew\"}",
                    periodEnd,
                    java.sql.Date.valueOf(attemptDate));
            try {
                channel().createPayment(new PaymentChannel.OrderPayment(
                        orderId,
                        outTradeNo,
                        (BigDecimal) version.get("price"),
                        "CNY",
                        "UWork 组织套餐自动续费"));
            } catch (Exception e) {
                // 渠道明确失败：订单 closed＋订阅 past_due＋revision+1＋催缴通知（不冒充成功）
                jdbc.update(
                        "UPDATE business_order SET status = 'closed' WHERE id = ? AND status ="
                                + " 'created'",
                        orderId);
                markPastDue(subscriptionId);
                sendRenewalNotice(ownerIdOf(subscriptionId), attemptCount(subscriptionId, periodEnd),
                        "自动续费扣款失败（渠道不可用），请尽快手动续费");
                return null;
            }
            sendRenewalNotice(ownerIdOf(subscriptionId), attemptCount(subscriptionId, periodEnd),
                    "组织订阅即将到期，已发起自动续费扣款（第 "
                            + (attempts == null ? 1 : attempts + 1) + "/3 次）");
            return orderId;
        });
    }

    /** 渠道回调失败（FAIL）后续处理：订单 closed 由回调半边完成；这里翻 past_due＋通知。 */
    public void markPastDue(String subscriptionId) {
        jdbc.update(
                "UPDATE business_subscription SET status = 'past_due', revision = revision + 1"
                        + " WHERE id = ? AND status IN ('active','past_due')",
                subscriptionId);
    }

    /** 到期提醒（催缴-7）：到期前 7 天与 1 天各一封；每订阅每时点一封幂等；独立于催缴计数。 */
    public int sendExpiryReminders(Instant now) {
        int sent = 0;
        sent += remindAt(now, Duration.ofDays(7), "day7");
        sent += remindAt(now, Duration.ofDays(1), "day1");
        return sent;
    }

    private int remindAt(Instant now, Duration window, String point) {
        List<String> subscriptions = jdbc.query(
                "SELECT s.id FROM business_subscription s WHERE s.owner_type = 'organization'"
                        + " AND s.status IN ('active','past_due') AND s.auto_renew = 0"
                        + " AND s.period_end > ? AND s.period_end <= ?",
                (rs, i) -> rs.getString(1),
                Timestamp.from(now),
                Timestamp.from(now.plus(window)));
        int sent = 0;
        for (String subscriptionId : subscriptions) {
            Integer already = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                            + " 'subscription.expiry_reminder' AND metadata LIKE ? AND metadata"
                            + " LIKE ?",
                    Integer.class,
                    "%\"subscription_id\": \"" + subscriptionId + "\"%",
                    "%\"point\": \"" + point + "\"%");
            if (already != null && already > 0) {
                continue; // 幂等不重发
            }
            String ownerId = ownerIdOf(subscriptionId);
            for (String email : managerEmails(ownerId)) {
                mail.send(new MailMessage(
                        email,
                        "UWork 订阅到期提醒",
                        "组织订阅将在 " + ("day1".equals(point) ? "1 天" : "7 天")
                                + "内到期（订阅 " + subscriptionId + "）。到期后席位清零、已购积分批次按自身"
                                + "有效期独立保留；可随时重新购买恢复。"));
            }
            jdbc.update(
                    "INSERT INTO system_audit_event (id, actor_type, actor_id, action, outcome,"
                            + " metadata) VALUES (?, 'system', 'renewal-job',"
                            + " 'subscription.expiry_reminder', 'success', ?)",
                    ShortId.next(),
                    "{\"subscription_id\": \"" + subscriptionId + "\", \"point\": \"" + point
                            + "\"}");
            sent++;
        }
        return sent;
    }

    private void sendRenewalNotice(String organizationId, int attempt, String body) {
        for (String email : managerEmails(organizationId)) {
            mail.send(new MailMessage(
                    email,
                    "UWork 续费催缴（第 " + attempt + "/3 次）",
                    body + "（组织 " + organizationId + "）"));
        }
    }

    private List<String> managerEmails(String organizationId) {
        if (organizationId == null) {
            return List.of();
        }
        return jdbc.query(
                "SELECT a.primary_email FROM business_membership m JOIN business_account a ON"
                        + " a.id = m.account_id WHERE m.organization_id = ? AND m.status ="
                        + " 'active' AND m.role IN ('owner','admin')",
                (rs, i) -> rs.getString(1),
                organizationId);
    }

    private String ownerIdOf(String subscriptionId) {
        List<String> ids = jdbc.queryForList(
                "SELECT owner_id FROM business_subscription WHERE id = ?", String.class,
                subscriptionId);
        return ids.isEmpty() ? null : ids.get(0);
    }

    private int attemptCount(String subscriptionId, Timestamp periodEnd) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_order WHERE subscription_id = ? AND"
                        + " renewal_period_end = ? AND order_type = 'renewal'",
                Integer.class,
                subscriptionId,
                periodEnd);
        return count == null ? 0 : count;
    }

    /** 渠道装配选择（整改 T02；P-R4）：uwork.payment.channel 必填显式配置，缺省 fake 全删。 */
    private PaymentChannel channel() {
        String name = environment.getRequiredProperty("uwork.payment.channel");
        return channels.stream()
                .filter(c -> c.name().equals(name))
                .findFirst()
                .orElseThrow(() -> new IllegalStateException("支付渠道未装配：" + name));
    }
}
