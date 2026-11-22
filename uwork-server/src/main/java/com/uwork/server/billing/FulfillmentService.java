package com.uwork.server.billing;

import com.uwork.server.audit.AuditService;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 订单履约（计划 T07/T08；§5.12/§7.4.7 回调事务；阶段 5 T-d01 扩个人主体参数化）：
 * 主体锁内版本校验→订阅/批次/席位/建团/审计同事务；幂等＝调用方 fulfillment_at 前置＋
 * 批次幂等键（order_id:lot_kind，§5.5.1）。个人面（§5.12 2026-11-23 登记）：one_time 充值包
 * 沿 first 批次路径无订阅行；订阅型 first 无占用建行；试用占位同事务转正式（试用行 canceled、
 * 批次保留，§5.3）；renewal/upgrade 与组织侧同一机制按 owner_type 参数化。
 * 冲突（revision 不符/单归属占用/退订后迟到成功）由调用方落 payment_conflict，不退款。
 */
@Service
public class FulfillmentService {

    private final JdbcTemplate jdbc;
    private final BillingSubjectRepository subjects;
    private final AuditService audit;
    private final ClockHolder clock;
    private final com.uwork.server.organization.OrganizationProvisioning provisioning;

    public FulfillmentService(
            JdbcTemplate jdbc,
            BillingSubjectRepository subjects,
            AuditService audit,
            ClockHolder clock,
            com.uwork.server.organization.OrganizationProvisioning provisioning) {
        this.jdbc = jdbc;
        this.subjects = subjects;
        this.audit = audit;
        this.clock = clock;
        this.provisioning = provisioning;
    }

    /** 履约结果：null=成功；非 null=冲突原因（payment_conflict，不履约不退款）。 */
    public String fulfillInTx(Map<String, Object> order) {
        String orderType = String.valueOf(order.get("order_type"));
        String ownerType = String.valueOf(order.get("owner_type"));
        String ownerId = String.valueOf(order.get("owner_id"));
        Integer expectedRevision = (Integer) order.get("expected_subscription_revision");
        Map<String, Object> version = jdbc.queryForMap(
                "SELECT pv.id, pv.billing_cycle, pv.credits_included, pv.bonus_credits,"
                        + " pv.validity_days, pv.seat_count, p.audience FROM"
                        + " business_plan_version pv JOIN business_plan p ON p.id = pv.plan_id"
                        + " WHERE pv.id = ?",
                String.valueOf(order.get("plan_version_id")));
        Instant now = clock.now();

        if ("account".equals(ownerType) && "first".equals(orderType)) {
            if ("personal".equals(String.valueOf(version.get("audience")))) {
                return fulfillPersonalFirst(order, version, expectedRevision, now);
            }
            return provisionOrganization(order, version, now); // 建团首购（三项判定）
        }
        // 在期订阅锁定做版本校验（组织无订阅＝到期后重新首购；个人 renewal/upgrade 同机制）
        List<Map<String, Object>> subscriptions = jdbc.queryForList(
                "SELECT id, revision, status, period_start, period_end, plan_version_id FROM"
                        + " business_subscription WHERE owner_type = ? AND owner_id = ?"
                        + " AND status IN ('active','past_due') FOR UPDATE",
                ownerType,
                ownerId);
        if ("first".equals(orderType)) {
            if (!subscriptions.isEmpty()) {
                return "subscription_already_active"; // 重新首购时已有占位（迟到成功等）
            }
            createSubscription(ownerId, version, now);
            grantLots(ownerType, ownerId, order, version);
            auditOrderFulfillment(order, "first");
            return null;
        }
        if (subscriptions.isEmpty()) {
            return "subscription_missing"; // renewal/upgrade 找不到在期订阅
        }
        Map<String, Object> subscription = subscriptions.get(0);
        int currentRevision = ((Number) subscription.get("revision")).intValue();
        if (expectedRevision == null || currentRevision != expectedRevision) {
            return "revision_mismatch:" + currentRevision; // SUBSCRIPTION_REVISION_CONFLICT 语义
        }
        subjects.ensure(ownerType, ownerId);
        subjects.lock(ownerType, ownerId);
        if ("renewal".equals(orderType)) {
            Instant periodEnd = ((Timestamp) subscription.get("period_end")).toInstant();
            Instant newEnd = "yearly".equals(version.get("billing_cycle"))
                    ? periodEnd.plus(Duration.ofDays(365))
                    : periodEnd.plus(Duration.ofDays(30));
            jdbc.update(
                    "UPDATE business_subscription SET period_start = ?, period_end = ?, revision ="
                            + " revision + 1, status = 'active' WHERE id = ?",
                    Timestamp.from(periodEnd),
                    Timestamp.from(newEnd),
                    subscription.get("id"));
        } else if ("upgrade".equals(orderType)) {
            // P-6：版本切换＋席位即时＋预检权益下一轮；旧批次不收回（回调后立即生效）
            jdbc.update(
                    "UPDATE business_subscription SET plan_version_id = ?, revision = revision + 1"
                            + " WHERE id = ?",
                    version.get("id"),
                    subscription.get("id"));
        }
        grantLots(ownerType, ownerId, order, version);
        auditOrderFulfillment(order, orderType);
        return null;
    }

    /**
     * 个人 first 履约（§5.12 2026-11-23 登记段）：one_time 充值包只发批次（无订阅行）；
     * 订阅型无占用→建 active 订阅＋首购批次；试用占位→同事务转正式（先取消用行 canceled、
     * auto_renew=0、revision+1，后建正式行——§5.3 顺序，不得先插正式行撞 uq_subscription_active）。
     */
    private String fulfillPersonalFirst(
            Map<String, Object> order,
            Map<String, Object> version,
            Integer expectedRevision,
            Instant now) {
        String ownerId = String.valueOf(order.get("owner_id"));
        if ("one_time".equals(String.valueOf(version.get("billing_cycle")))) {
            grantLots("account", ownerId, order, version); // 一次性充值包沿 first 批次路径
            auditOrderFulfillment(order, "first");
            return null;
        }
        List<Map<String, Object>> subscriptions = jdbc.queryForList(
                "SELECT id, revision, status FROM business_subscription"
                        + " WHERE owner_type = 'account' AND owner_id = ?"
                        + " AND status IN ('active','past_due') FOR UPDATE",
                ownerId);
        String orderSubscriptionId = order.get("subscription_id") == null
                ? null
                : String.valueOf(order.get("subscription_id"));
        if (subscriptions.isEmpty()) {
            if (orderSubscriptionId == null && expectedRevision == null) {
                createAccountSubscription(ownerId, version, now);
                grantLots("account", ownerId, order, version);
                auditOrderFulfillment(order, "first");
                return null;
            }
            // 预期试用占位但已无在期行：锚定行仍在（迟到翻转/已转化）→陈旧版本；
            // 行彻底消失→subscription_missing（冲突原因进 payment_conflict 留痕，§5.12）
            List<Integer> anchored = orderSubscriptionId == null
                    ? List.of()
                    : jdbc.queryForList(
                            "SELECT revision FROM business_subscription WHERE id = ?",
                            Integer.class,
                            orderSubscriptionId);
            return anchored.isEmpty()
                    ? "subscription_missing"
                    : "revision_mismatch:" + anchored.get(0);
        }
        Map<String, Object> current = subscriptions.get(0);
        int currentRevision = ((Number) current.get("revision")).intValue();
        if (orderSubscriptionId == null || expectedRevision == null
                || !orderSubscriptionId.equals(String.valueOf(current.get("id")))
                || currentRevision != expectedRevision) {
            return "revision_mismatch:" + currentRevision; // 陈旧试用锚点/非试用占位
        }
        // 试用转正式同事务：试用行 canceled＋批次保留（D-03 独立 expires_at，不收回）
        jdbc.update(
                "UPDATE business_subscription SET status = 'canceled', auto_renew = 0,"
                        + " revision = revision + 1 WHERE id = ? AND revision = ?",
                orderSubscriptionId,
                expectedRevision);
        createAccountSubscription(ownerId, version, now);
        grantLots("account", ownerId, order, version);
        auditOrderFulfillment(order, "first");
        return null;
    }

    // ===== 建团首购（§7.4.7）：收敛至 organization.OrganizationProvisioning（T08 抽取；
    // 过渡代开共用同一写入函数族——T02 私有承载完成收敛）=====

    private String provisionOrganization(
            Map<String, Object> order, Map<String, Object> version, Instant now) {
        Map<String, Object> context = parseContext(String.valueOf(order.get("purchase_context")));
        return provisioning.provisionFromFirstPurchase(
                String.valueOf(order.get("owner_id")), context, version,
                String.valueOf(order.get("id")));
    }

    private void createSubscription(String ownerId, Map<String, Object> version, Instant now) {
        Instant periodEnd = "yearly".equals(version.get("billing_cycle"))
                ? now.plus(Duration.ofDays(365))
                : now.plus(Duration.ofDays(30));
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_version_id,"
                        + " status, period_start, period_end, auto_renew) VALUES (?,"
                        + " 'organization', ?, ?, 'active', ?, ?, 0)",
                ShortId.next(),
                ownerId,
                version.get("id"),
                Timestamp.from(now),
                Timestamp.from(periodEnd));
    }

    /** 个人订阅行（§5.12：owner_type='account'，同组织侧周期口径）。 */
    private void createAccountSubscription(String ownerId, Map<String, Object> version, Instant now) {
        Instant periodEnd = "yearly".equals(version.get("billing_cycle"))
                ? now.plus(Duration.ofDays(365))
                : now.plus(Duration.ofDays(30));
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_version_id,"
                        + " status, period_start, period_end, auto_renew) VALUES (?,"
                        + " 'account', ?, ?, 'active', ?, ?, 0)",
                ShortId.next(),
                ownerId,
                version.get("id"),
                Timestamp.from(now),
                Timestamp.from(periodEnd));
    }

    /**
     * 批次发放（幂等键 order_id:lot_kind）：组织侧收敛至 OrganizationProvisioning
     * .grantPurchaseLots；个人侧（T-d01）＝同一口径直发（source='purchase'、bonus 30 天、
     * lot 幂等键前置查重），不引入第二套发放语义。
     */
    private void grantLots(
            String ownerType, String ownerId, Map<String, Object> order, Map<String, Object> version) {
        if ("organization".equals(ownerType)) {
            provisioning.grantPurchaseLots(ownerId, String.valueOf(order.get("id")), version);
            return;
        }
        String orderId = String.valueOf(order.get("id"));
        Timestamp expiry = validityExpiry(version.get("validity_days"));
        grantAccountLot(ownerId, IdempotencyKeys.orderGrant(orderId, "first"),
                (BigDecimal) version.get("credits_included"), expiry);
        BigDecimal bonus = (BigDecimal) version.get("bonus_credits");
        if (bonus != null && bonus.signum() > 0) {
            grantAccountLot(ownerId, IdempotencyKeys.orderGrant(orderId, "bonus"), bonus,
                    Timestamp.from(clock.now().plus(Duration.ofDays(30))));
        }
    }

    /** 个人批次（幂等键 order_id:lot_kind；source='purchase'；零额不落行）。 */
    private void grantAccountLot(
            String ownerId, String idempotencyKey, BigDecimal credits, Timestamp expiresAt) {
        if (credits == null || credits.signum() <= 0) {
            return;
        }
        Integer existing = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                Integer.class,
                idempotencyKey);
        if (existing != null && existing > 0) {
            return; // 幂等：重复回调不重复发批次
        }
        String lotId = ShortId.next();
        String orderId = idempotencyKey.substring(0, idempotencyKey.lastIndexOf(':'));
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, status, expires_at, rate_snapshot) VALUES (?, 'account',"
                        + " ?, 'purchase', ?, ?, 'active', ?, '{}')",
                lotId,
                ownerId,
                credits,
                credits,
                expiresAt);
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                        + " entry_type, delta, balance_after, ref_type, ref_id, rate_version,"
                        + " idempotency_key) VALUES (?, 'account', ?, 'grant', ?, ?, 'order', ?,"
                        + " 1, ?)",
                lotId,
                ownerId,
                credits,
                credits,
                orderId,
                idempotencyKey);
    }

    private Timestamp validityExpiry(Object days) {
        if (days == null) {
            return null;
        }
        return Timestamp.from(clock.now().plus(Duration.ofDays(((Number) days).longValue())));
    }

    private void auditOrderFulfillment(Map<String, Object> order, String orderType) {
        audit.append(
                "subscription.fulfilled",
                actorOf(order),
                null,
                Map.of(
                        "order_id", String.valueOf(order.get("id")),
                        "order_type", orderType,
                        "owner_type", String.valueOf(order.get("owner_type")),
                        "owner_id", String.valueOf(order.get("owner_id"))));
    }

    /** 审计 actor＝下单账号（组织主体订单经 purchase_context.purchaser_account_id 回溯）。 */
    private String actorOf(Map<String, Object> order) {
        Map<String, Object> context = parseContext(String.valueOf(order.get("purchase_context")));
        Object purchaser = context.get("purchaser_account_id");
        return purchaser != null ? String.valueOf(purchaser) : String.valueOf(order.get("owner_id"));
    }

    private Map<String, Object> parseContext(String json) {
        Map<String, Object> result = new LinkedHashMap<>();
        try {
            var root = new tools.jackson.databind.ObjectMapper().readTree(json);
            root.propertyNames().forEach(name -> result.put(name, root.path(name).asString(null)));
        } catch (Exception e) {
            // 载荷不可解析按空上下文处理（冲突路径兜底）
        }
        return result;
    }
}
