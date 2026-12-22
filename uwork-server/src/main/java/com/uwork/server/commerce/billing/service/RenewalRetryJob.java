package com.uwork.server.commerce.billing.service;

import com.uwork.server.platform.mail.service.MailConfigService;
import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.common.ApiException;
import com.uwork.server.platform.mail.model.MailMessage;
import com.uwork.server.commerce.payment.manager.PaymentChannel;
import com.uwork.server.commerce.plan.model.PlanDO;
import com.uwork.server.commerce.plan.dao.PlanRepository;
import com.uwork.server.commerce.plan.model.PlanSnapshotDO;
import com.uwork.server.commerce.plan.service.PlanSnapshotService;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import com.uwork.server.common.TraceContext;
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
 * 催缴重试任务（计划 T09；US-ENT-16 P-7；§5.12/§5.9；HAZARD-24；阶段 5 T-d02 扩个人主体）：
 * 到期前 3 天窗口逐日扫描（auto_renew=1 且 active/past_due，组织与个人订阅同任务同口径——
 * US-CLI-73 与 US-ENT-16 参数化复用，不复制实现），每周期至多 3 次尝试
 * （按全部已创建尝试计数，含进行中/成功）、UTC 每日至多一笔（uq_order_renewal_day＋业务键）；
 * 先落库再调渠道；SKIP LOCKED 领取防双实例重复；催缴通知随尝试（每周期 ≤3 封——组织发
 * owner/admin、个人发账号邮箱）；到期提醒 7/1 天独立计数（US-CLI-47 口径）。
 * IT 直调方法（now 参数注入），不依赖调度触发。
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
    private final com.uwork.server.platform.mail.service.MailConfigService mail;
    private final ClockHolder clock;
    private final org.springframework.core.env.Environment environment;
    private final PlanRepository plans;
    private final PlanSnapshotService snapshots;

    public RenewalRetryJob(
            JdbcTemplate jdbc,
            TransactionTemplate tx,
            BillingSubjectRepository subjects,
            List<PaymentChannel> channels,
            com.uwork.server.platform.mail.service.MailConfigService mail,
            ClockHolder clock,
            org.springframework.core.env.Environment environment,
            PlanRepository plans,
            PlanSnapshotService snapshots) {
        this.jdbc = jdbc;
        this.tx = tx;
        this.subjects = subjects;
        this.channels = channels;
        this.mail = mail;
        this.clock = clock;
        this.environment = environment;
        this.plans = plans;
        this.snapshots = snapshots;
    }

    /** 调度入口（每小时 ：40 UTC 窗口扫描；P-6）。 */
    @Scheduled(cron = "0 40 * * * *", zone = "UTC")
    public void scheduledRenewalScan() {
        TraceContext.inJob("RenewalRetryJob.scheduledRenewalScan", () -> {
            scanRenewals(clock.now());
            sendExpiryReminders(clock.now());
        });
    }

    /**
     * 催缴扫描（§5.12）：候选→逐订阅 SKIP LOCKED 领取→锁内复验（auto_renew/状态/窗口/
     * 尝试计数/当日一笔/在途订单）→先落库再调渠道→通知。返回创建的尝试数。
     */
    public int scanRenewals(Instant now) {
        List<String> candidates = jdbc.query(
                "SELECT s.id FROM business_subscription s WHERE s.auto_renew = 1"
                        + " AND s.status IN ('active','past_due')"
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

    /**
     * 单订阅尝试创建（SKIP LOCKED 领取；返回订单 ID 或 null＝未创建）。
     * 整改 T05（F-06；§5.12 登记口径）：事务仅落库（created）即提交，渠道 createPayment
     * 调用移出事务与订阅行锁——渠道悬挂/慢调用不再长时间持锁；渠道明确失败 → 订单 closed
     * （终态释放键）＋past_due＋通知，下日可重试。
     */
    private String tryCreateAttempt(String subscriptionId, Instant now) {
        SubscriptionOwner owner = ownerOf(subscriptionId);
        if (owner != null) {
            subjects.ensure(owner.ownerType(), owner.ownerId()); // 首触初始化在锁外（T07 F19 先例）
        }
        PreparedAttempt attempt = tx.execute(status -> prepareAttempt(subscriptionId, now));
        if (attempt == null) {
            return null;
        }
        try {
            channel().createPayment(new PaymentChannel.OrderPayment(
                    attempt.orderId(),
                    attempt.outTradeNo(),
                    attempt.amount(),
                    attempt.currency(),
                    attempt.ownerType().equals("account") ? "UWork 个人套餐自动续费" : "UWork 组织套餐自动续费"));
        } catch (Exception e) {
            // 渠道明确失败（事务外捕获）：订单 closed＋订阅 past_due＋催缴通知（不冒充成功）
            jdbc.update(
                    "UPDATE business_order SET status = 'closed', business_key ="
                            + " CONCAT(business_key, '#', id) WHERE id = ? AND status = 'created'",
                    attempt.orderId());
            markPastDue(subscriptionId);
            sendRenewalNotice(subscriptionId, attempt.attemptNo(),
                    "自动续费支付渠道暂不可用，本次尝试已关闭，请到控制台完成支付");
            return null;
        }
        // 催缴通知（P-R6；§5.12 整改登记口径）：引导「到控制台完成支付」，不宣称已自动扣款
        sendRenewalNotice(subscriptionId, attempt.attemptNo(),
                (attempt.ownerType().equals("account") ? "个人订阅" : "组织订阅")
                        + "即将到期，续费订单已生成，请到控制台完成支付（第 "
                        + attempt.attemptNo() + "/" + MAX_ATTEMPTS_PER_CYCLE + " 次）");
        return attempt.orderId();
    }

    /** 建单事务产物（渠道外呼所需快照）。 */
    private record PreparedAttempt(
            String orderId, String ownerType, String outTradeNo, BigDecimal amount,
            String currency, Timestamp periodEnd, int attemptNo) {}

    /** 订阅主体定位（组织/个人参数化）。 */
    private record SubscriptionOwner(String ownerType, String ownerId) {}

    /** 建单事务体（锁内复验＋计数＋超时关单＋每日去重＋INSERT，随事务提交）。 */
    private PreparedAttempt prepareAttempt(String subscriptionId, Instant now) {
        List<Map<String, Object>> locked = jdbc.queryForList(
                "SELECT s.id, s.owner_type, s.owner_id, ps.plan_id, s.status, s.auto_renew,"
                        + " s.period_end, s.revision, ps.audience, ps.billing_cycle"
                        + " FROM business_subscription s"
                        + " JOIN business_plan_snapshot ps ON ps.id = s.plan_snapshot_id WHERE s.id = ?"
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
        try {
            SubscriptionRenewalPolicy.requireRenewable(
                    String.valueOf(subscription.get("owner_type")),
                    String.valueOf(subscription.get("audience")),
                    String.valueOf(subscription.get("billing_cycle")));
        } catch (ApiException e) {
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
        LocalDate attemptDate = now.atZone(ZoneOffset.UTC).toLocalDate();
        // 在途订单未确认前不建下一尝试（防延迟成功与重试双扣）；但其当日窗口已过仍未支付
        // → 超时关闭（终态释放键第四处，P-R1）后允许当日新建——「进行中」以未超时为界
        //（整改 T05；§5.12 登记口径）
        Integer inFlight = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_order WHERE subscription_id = ?"
                        + " AND renewal_period_end = ? AND order_type = 'renewal'"
                        + " AND status = 'created'",
                Integer.class,
                subscriptionId,
                periodEnd);
        if (inFlight != null && inFlight > 0) {
            boolean anyClosed = false;
            List<Map<String, Object>> staleOrders = jdbc.queryForList(
                    "SELECT id, renewal_attempt_date FROM business_order WHERE subscription_id = ?"
                            + " AND renewal_period_end = ? AND order_type = 'renewal'"
                            + " AND status = 'created'",
                    subscriptionId,
                    periodEnd);
            for (Map<String, Object> stale : staleOrders) {
                java.sql.Date attemptDay = (java.sql.Date) stale.get("renewal_attempt_date");
                if (attemptDay != null && attemptDay.toLocalDate().isBefore(attemptDate)) {
                    jdbc.update(
                            "UPDATE business_order SET status = 'closed', business_key ="
                                    + " CONCAT(business_key, '#', id) WHERE id = ?"
                                    + " AND status = 'created'",
                            stale.get("id"));
                    anyClosed = true;
                }
            }
            if (!anyClosed) {
                return null; // 当日在途且未超时：不建第二笔
            }
        }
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
        // 先落库（expected_revision=锁内当前值）即随事务提交；渠道调用在事务外（整改 T05）
        PlanDO plan = plans.findPlan(String.valueOf(subscription.get("plan_id"))).orElse(null);
        if (plan == null || !"active".equals(plan.status())) {
            if (renewalBlockedNoticeExists(subscriptionId, periodEnd)) {
                return null;
            }
            jdbc.update(
                    "INSERT INTO system_audit_event (id, actor_type, actor_id, action, outcome,"
                            + " metadata) VALUES (?, 'system', 'renewal-job',"
                            + " 'subscription.renewal_blocked', 'success', ?)",
                    ShortId.next(),
                    cn.hutool.json.JSONUtil.toJsonStr(Map.of(
                            "subscription_id", subscriptionId,
                            "period_end", periodEnd.toInstant().getEpochSecond())));
            markPastDue(subscriptionId);
            sendRenewalNotice(subscriptionId, 1,
                    "当前套餐已下架，自动续费未建单，请选择在售套餐恢复");
            return null;
        }
        PlanSnapshotDO snapshot = snapshots.snapshotCurrent(plan.id());
        String ownerType = String.valueOf(subscription.get("owner_type"));
        String ownerId = String.valueOf(subscription.get("owner_id"));
        String orderId = ShortId.next();
        String outTradeNo = "UW" + TRADE_NO_TIME.format(now)
                + "%06d".formatted(RANDOM.nextInt(1_000_000));
        // purchase_context 走 Hutool 统一 JSON 写入（P-R5；无用户输入字段，防平行实现回潮）
        Map<String, Object> context = new java.util.LinkedHashMap<>();
        context.put("purchaser_account_id", "renewal-job");
        context.put("owner_type", ownerType);
        if ("organization".equals(ownerType)) {
            context.put("organization_id", ownerId);
        } else {
            context.put("account_id", ownerId);
        }
        context.put("channel", "auto_renew");
        jdbc.update(
                "INSERT INTO business_order (id, owner_type, owner_id, plan_snapshot_id,"
                        + " out_trade_no, amount, currency, status, order_type,"
                        + " subscription_id, expected_subscription_revision, business_key,"
                        + " purchase_context, renewal_period_end, renewal_attempt_date)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, 'created', 'renewal',"
                        + " ?, ?, ?, ?, ?, ?)",
                orderId,
                ownerType,
                ownerId,
                snapshot.id(),
                outTradeNo,
                snapshot.price(),
                snapshot.currency(),
                subscriptionId,
                ((Number) subscription.get("revision")).intValue(),
                "renewal:" + subscriptionId + ":" + periodEnd.toInstant().getEpochSecond()
                        + ":" + attemptDate,
                cn.hutool.json.JSONUtil.toJsonStr(
                        new cn.hutool.json.JSONObject(
                                context, cn.hutool.json.JSONConfig.create().setOrder(true))),
                periodEnd,
                java.sql.Date.valueOf(attemptDate));
        return new PreparedAttempt(
                orderId,
                ownerType,
                outTradeNo,
                snapshot.price(),
                snapshot.currency() == null ? "CNY" : snapshot.currency(),
                periodEnd,
                (attempts == null ? 0 : attempts) + 1);
    }

    private boolean renewalBlockedNoticeExists(String subscriptionId, Timestamp periodEnd) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                        + " 'subscription.renewal_blocked' AND metadata LIKE ?"
                        + " AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.period_end')) = ?",
                Integer.class,
                "%\"" + subscriptionId + "\"%",
                String.valueOf(periodEnd.toInstant().getEpochSecond()));
        return count != null && count > 0;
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
                "SELECT s.id FROM business_subscription s WHERE s.status IN ('active','past_due')"
                        + " AND s.auto_renew = 0 AND s.period_end > ? AND s.period_end <= ?",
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
            SubscriptionOwner owner = ownerOf(subscriptionId);
            for (String email : noticeRecipients(owner)) {
                mail.send(new MailMessage(
                        email,
                        "UWork 订阅到期提醒",
                        ("organization".equals(owner.ownerType()) ? "组织订阅" : "个人订阅")
                                + "将在 " + ("day1".equals(point) ? "1 天" : "7 天")
                                + "内到期（订阅 " + subscriptionId + "）。到期后已购积分批次按自身"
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

    private void sendRenewalNotice(String subscriptionId, int attempt, String body) {
        SubscriptionOwner owner = ownerOf(subscriptionId);
        // 组织＝组织 ID 锚定（管理者群发）；个人＝订阅 ID 锚定（账号单收）
        String suffix = owner != null && "organization".equals(owner.ownerType())
                ? "（组织 " + owner.ownerId() + "）"
                : "（订阅 " + subscriptionId + "）";
        for (String email : noticeRecipients(owner)) {
            mail.send(new MailMessage(
                    email,
                    "UWork 续费催缴（第 " + attempt + "/3 次）",
                    body + suffix));
        }
    }

    /** 催缴/提醒收件人：组织＝owner/admin 管理者邮箱；个人＝账号邮箱（§5.12 参数化口径）。 */
    private List<String> noticeRecipients(SubscriptionOwner owner) {
        if (owner == null) {
            return List.of();
        }
        if ("organization".equals(owner.ownerType())) {
            return managerEmails(owner.ownerId());
        }
        return jdbc.queryForList(
                "SELECT primary_email FROM business_account WHERE id = ?",
                String.class,
                owner.ownerId());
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

    private SubscriptionOwner ownerOf(String subscriptionId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT owner_type, owner_id FROM business_subscription WHERE id = ?",
                subscriptionId);
        if (rows.isEmpty()) {
            return null;
        }
        return new SubscriptionOwner(
                String.valueOf(rows.get(0).get("owner_type")),
                String.valueOf(rows.get(0).get("owner_id")));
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
