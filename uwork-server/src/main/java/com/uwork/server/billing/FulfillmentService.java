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
 * 订单履约（计划 T07/T08；§5.12/§7.4.7 回调事务）：主体锁内版本校验→订阅/批次/席位/建团/审计
 * 同事务；幂等＝调用方 fulfillment_at 前置＋批次幂等键（order_id:lot_kind，§5.5.1）。
 * 冲突（revision 不符/单归属占用/退订后迟到成功）由调用方落 payment_conflict，不退款。
 */
@Service
public class FulfillmentService {

    private final JdbcTemplate jdbc;
    private final BillingSubjectRepository subjects;
    private final AuditService audit;
    private final ClockHolder clock;

    public FulfillmentService(
            JdbcTemplate jdbc,
            BillingSubjectRepository subjects,
            AuditService audit,
            ClockHolder clock) {
        this.jdbc = jdbc;
        this.subjects = subjects;
        this.audit = audit;
        this.clock = clock;
    }

    /** 履约结果：null=成功；非 null=冲突原因（payment_conflict，不履约不退款）。 */
    public String fulfillInTx(Map<String, Object> order) {
        String orderType = String.valueOf(order.get("order_type"));
        String ownerType = String.valueOf(order.get("owner_type"));
        String ownerId = String.valueOf(order.get("owner_id"));
        Integer expectedRevision = (Integer) order.get("expected_subscription_revision");
        Map<String, Object> version = jdbc.queryForMap(
                "SELECT pv.id, pv.billing_cycle, pv.credits_included, pv.bonus_credits,"
                        + " pv.validity_days, pv.seat_count FROM business_plan_version pv"
                        + " WHERE pv.id = ?",
                String.valueOf(order.get("plan_version_id")));
        Instant now = clock.now();

        if ("account".equals(ownerType) && "first".equals(orderType)) {
            return provisionOrganization(order, version, now); // 建团首购（三项判定）
        }
        // 组织主体：锁定既有订阅做版本校验（无订阅＝到期后重新首购）
        List<Map<String, Object>> subscriptions = jdbc.queryForList(
                "SELECT id, revision, status, period_start, period_end, plan_version_id FROM"
                        + " business_subscription WHERE owner_type = 'organization' AND owner_id = ?"
                        + " AND status IN ('active','past_due') FOR UPDATE",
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
        subjects.ensure("organization", ownerId);
        subjects.lock("organization", ownerId);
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
            // P-6：版本切换＋席位即时＋预检权益下一轮；旧批次不收回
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

    // ===== 建团首购（§7.4.7：回调事务内建组织+owner+订阅+首购批次；T08 深化抽取 Provisioning）=====

    private String provisionOrganization(
            Map<String, Object> order, Map<String, Object> version, Instant now) {
        String purchaser = String.valueOf(order.get("owner_id"));
        Map<String, Object> context = parseContext(String.valueOf(order.get("purchase_context")));
        String organizationName = String.valueOf(context.get("organization_name"));
        // 回调窗口单归属双校验（P-3）：占用即冲突，不建团不退款
        Boolean occupied = jdbc.queryForObject(
                "SELECT COUNT(*) > 0 FROM business_membership WHERE account_id = ?"
                        + " AND status IN ('active','suspended','leaving')",
                Boolean.class,
                purchaser);
        if (Boolean.TRUE.equals(occupied)) {
            return "account_already_in_organization";
        }
        String orgId = ShortId.next();
        jdbc.update(
                "INSERT INTO business_organization (id, name, credit_code, owner_account_id,"
                        + " status) VALUES (?, ?, ?, ?, 'active')",
                orgId,
                organizationName,
                context.get("credit_code"),
                purchaser);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES (?, ?, ?, 'owner', 'active', 1, ?)",
                ShortId.next(),
                orgId,
                purchaser,
                Timestamp.from(now));
        jdbc.update(
                "INSERT INTO business_billing_subject (owner_type, owner_id) VALUES"
                        + " ('organization', ?) ON DUPLICATE KEY UPDATE owner_id = VALUES(owner_id)",
                orgId);
        createSubscription(orgId, version, now);
        grantLots("organization", orgId, order, version);
        // 审计建团+订阅两事件（actor=发起账号，§7.4.7）
        audit.append("organization.create", purchaser, null,
                Map.of("organization_id", orgId, "name", organizationName, "source", "first_purchase"));
        audit.append("subscription.fulfilled", purchaser, null,
                Map.of("organization_id", orgId, "order_id", String.valueOf(order.get("id")),
                        "order_type", "first"));
        return null;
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

    /** 批次发放（幂等键 order_id:lot_kind；source='purchase'；有效期沿版本 validity_days）。 */
    private void grantLots(
            String ownerType, String ownerId, Map<String, Object> order, Map<String, Object> version) {
        grantLot(ownerType, ownerId, order, "first",
                (BigDecimal) version.get("credits_included"),
                daysFromNow(version.get("validity_days")));
        BigDecimal bonus = (BigDecimal) version.get("bonus_credits");
        if (bonus != null && bonus.signum() > 0) {
            grantLot(ownerType, ownerId, order, "bonus", bonus, daysFromNow(30));
        }
    }

    private void grantLot(
            String ownerType,
            String ownerId,
            Map<String, Object> order,
            String kind,
            BigDecimal credits,
            Timestamp expiresAt) {
        if (credits == null || credits.signum() <= 0) {
            return;
        }
        String orderId = String.valueOf(order.get("id"));
        String idempotencyKey = IdempotencyKeys.orderGrant(orderId, kind);
        Integer existing = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                Integer.class,
                idempotencyKey);
        if (existing != null && existing > 0) {
            return; // 幂等：重复回调不重复发批次
        }
        String lotId = ShortId.next();
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, status, expires_at, rate_snapshot) VALUES (?, ?, ?,"
                        + " 'purchase', ?, ?, 'active', ?, '{}')",
                lotId,
                ownerType,
                ownerId,
                credits,
                credits,
                expiresAt);
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                        + " entry_type, delta, balance_after, ref_type, ref_id, rate_version,"
                        + " idempotency_key) VALUES (?, ?, ?, 'grant', ?, ?, 'order', ?, 1, ?)",
                lotId,
                ownerType,
                ownerId,
                credits,
                credits,
                orderId,
                idempotencyKey);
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

    private Timestamp daysFromNow(Object days) {
        if (days == null) {
            return null;
        }
        return Timestamp.from(clock.now().plus(Duration.ofDays(((Number) days).longValue())));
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
