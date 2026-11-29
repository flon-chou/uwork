package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.commerce.model.OrganizationProvisioningPort;
import com.uwork.server.commerce.model.OrganizationSeatGuardPort;
import com.uwork.server.commerce.plan.dao.PlanRepository;
import com.uwork.server.platform.audit.service.AuditService;
import com.uwork.server.commerce.plan.dao.PlanRepository.PlanSnapshotRow;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/** 订单履约：按订单快照写订阅、积分批次与席位，续费或升级成功后切换订阅快照。 */
@Service
public class FulfillmentService {

    private final JdbcTemplate jdbc;
    private final BillingSubjectRepository subjects;
    private final AuditService audit;
    private final ClockHolder clock;
    private final OrganizationProvisioningPort provisioning;
    private final com.uwork.server.commerce.plan.dao.PlanRepository plans;
    private final OrganizationSeatGuardPort seatGuard;

    public FulfillmentService(
            JdbcTemplate jdbc,
            BillingSubjectRepository subjects,
            AuditService audit,
            ClockHolder clock,
            OrganizationProvisioningPort provisioning,
            com.uwork.server.commerce.plan.dao.PlanRepository plans,
            OrganizationSeatGuardPort seatGuard) {
        this.jdbc = jdbc;
        this.subjects = subjects;
        this.audit = audit;
        this.clock = clock;
        this.provisioning = provisioning;
        this.plans = plans;
        this.seatGuard = seatGuard;
    }

    public String fulfillInTx(Map<String, Object> order) {
        String orderType = String.valueOf(order.get("order_type"));
        String ownerType = String.valueOf(order.get("owner_type"));
        String ownerId = String.valueOf(order.get("owner_id"));
        Integer expectedRevision = (Integer) order.get("expected_subscription_revision");
        PlanSnapshotRow snapshot = plans.findSnapshot(String.valueOf(order.get("plan_snapshot_id")))
                .orElseThrow(() -> new IllegalStateException("订单套餐快照不存在"));
        String contractConflict = validateOrderSnapshot(snapshot, ownerType, orderType);
        if (contractConflict != null) {
            return contractConflict;
        }
        if ("organization".equals(snapshot.audience()) && "organization".equals(ownerType)) {
            String seatConflict = seatGuard.validateLocked(ownerId, snapshot.seatCount());
            if (seatConflict != null) {
                return seatConflict;
            }
        }
        Instant now = clock.now();

        if ("account".equals(ownerType) && "first".equals(orderType)) {
            if ("personal".equals(snapshot.audience())) {
                return fulfillPersonalFirst(order, snapshot, expectedRevision, now);
            }
            return provisionOrganization(order, snapshot, now);
        }
        List<Map<String, Object>> subscriptions = jdbc.queryForList(
                "SELECT id, revision, status, period_start, period_end, plan_snapshot_id FROM"
                        + " business_subscription WHERE owner_type = ? AND owner_id = ?"
                        + " AND status IN ('active','past_due') FOR UPDATE",
                ownerType,
                ownerId);
        if ("first".equals(orderType)) {
            if (!subscriptions.isEmpty()) {
                return "subscription_already_active";
            }
            createSubscription(ownerType, ownerId, snapshot, now);
            grantLots(ownerType, ownerId, order, snapshot);
            auditOrderFulfillment(order, "first");
            return null;
        }
        if (subscriptions.isEmpty()) {
            return "subscription_missing";
        }
        Map<String, Object> subscription = subscriptions.get(0);
        int currentRevision = ((Number) subscription.get("revision")).intValue();
        if (expectedRevision == null || currentRevision != expectedRevision) {
            return "revision_mismatch:" + currentRevision;
        }
        subjects.ensure(ownerType, ownerId);
        subjects.lock(ownerType, ownerId);
        if ("renewal".equals(orderType)) {
            Instant periodEnd = ((Timestamp) subscription.get("period_end")).toInstant();
            Instant newEnd = "yearly".equals(snapshot.billingCycle())
                    ? periodEnd.plus(Duration.ofDays(365))
                    : periodEnd.plus(Duration.ofDays(30));
            jdbc.update(
                    "UPDATE business_subscription SET plan_snapshot_id = ?, period_start = ?,"
                            + " period_end = ?, revision = revision + 1, status = 'active'"
                            + " WHERE id = ?",
                    snapshot.id(),
                    Timestamp.from(periodEnd),
                    Timestamp.from(newEnd),
                    subscription.get("id"));
        } else if ("upgrade".equals(orderType)) {
            jdbc.update(
                    "UPDATE business_subscription SET plan_snapshot_id = ?, revision = revision + 1"
                            + " WHERE id = ?",
                    snapshot.id(),
                    subscription.get("id"));
        }
        grantLots(ownerType, ownerId, order, snapshot);
        auditOrderFulfillment(order, orderType);
        return null;
    }

    private String validateOrderSnapshot(
            PlanSnapshotRow snapshot, String ownerType, String orderType) {
        if ("personal".equals(snapshot.audience())) {
            return "account".equals(ownerType) ? null : "snapshot_owner_type_mismatch";
        }
        if ("organization".equals(snapshot.audience())) {
            if ("one_time".equals(snapshot.billingCycle())) {
                return "organization_one_time_invalid";
            }
            if ("organization".equals(ownerType)) {
                return null;
            }
            return "account".equals(ownerType) && "first".equals(orderType)
                    ? null
                    : "snapshot_owner_type_mismatch";
        }
        return "snapshot_audience_invalid";
    }

    private String fulfillPersonalFirst(
            Map<String, Object> order,
            PlanSnapshotRow snapshot,
            Integer expectedRevision,
            Instant now) {
        String ownerId = String.valueOf(order.get("owner_id"));
        if ("one_time".equals(snapshot.billingCycle())) {
            grantLots("account", ownerId, order, snapshot);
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
                createSubscription("account", ownerId, snapshot, now);
                grantLots("account", ownerId, order, snapshot);
                auditOrderFulfillment(order, "first");
                return null;
            }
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
            return "revision_mismatch:" + currentRevision;
        }
        jdbc.update(
                "UPDATE business_subscription SET status = 'canceled', auto_renew = 0,"
                        + " revision = revision + 1 WHERE id = ? AND revision = ?",
                orderSubscriptionId,
                expectedRevision);
        createSubscription("account", ownerId, snapshot, now);
        grantLots("account", ownerId, order, snapshot);
        auditOrderFulfillment(order, "first");
        return null;
    }

    private String provisionOrganization(
            Map<String, Object> order, PlanSnapshotRow snapshot, Instant now) {
        Map<String, Object> context = parseContext(String.valueOf(order.get("purchase_context")));
        return provisioning.provisionFromFirstPurchase(
                String.valueOf(order.get("owner_id")), context, snapshot,
                String.valueOf(order.get("id")));
    }

    private void createSubscription(
            String ownerType, String ownerId, PlanSnapshotRow snapshot, Instant now) {
        Instant periodEnd = "yearly".equals(snapshot.billingCycle())
                ? now.plus(Duration.ofDays(365))
                : now.plus(Duration.ofDays(30));
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_snapshot_id,"
                        + " status, period_start, period_end, auto_renew) VALUES (?,"
                        + " ?, ?, ?, 'active', ?, ?, 0)",
                ShortId.next(),
                ownerType,
                ownerId,
                snapshot.id(),
                Timestamp.from(now),
                Timestamp.from(periodEnd));
    }

    private void grantLots(
            String ownerType, String ownerId, Map<String, Object> order, PlanSnapshotRow snapshot) {
        if ("organization".equals(ownerType)) {
            provisioning.grantPurchaseLots(ownerId, String.valueOf(order.get("id")), snapshot);
            return;
        }
        String orderId = String.valueOf(order.get("id"));
        Timestamp expiry = validityExpiry(snapshot.validityDays());
        grantAccountLot(ownerId, IdempotencyKeys.orderGrant(orderId, "first"),
                snapshot.creditsIncluded(), expiry, snapshot.id());
        BigDecimal bonus = snapshot.bonusCredits();
        if (bonus != null && bonus.signum() > 0) {
            grantAccountLot(ownerId, IdempotencyKeys.orderGrant(orderId, "bonus"), bonus,
                    Timestamp.from(clock.now().plus(Duration.ofDays(30))), snapshot.id());
        }
    }

    private void grantAccountLot(
            String ownerId, String idempotencyKey, BigDecimal credits, Timestamp expiresAt,
            String snapshotId) {
        if (credits == null || credits.signum() <= 0) {
            return;
        }
        Integer existing = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                Integer.class,
                idempotencyKey);
        if (existing != null && existing > 0) {
            return;
        }
        String lotId = ShortId.next();
        String orderId = idempotencyKey.substring(0, idempotencyKey.lastIndexOf(':'));
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, status, expires_at, rate_snapshot, plan_snapshot_id) VALUES"
                        + " (?, 'account', ?, 'purchase', ?, ?, 'active', ?, '{}', ?)",
                lotId,
                ownerId,
                credits,
                credits,
                expiresAt,
                snapshotId);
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

    private Timestamp validityExpiry(Integer days) {
        if (days == null) {
            return null;
        }
        return Timestamp.from(clock.now().plus(Duration.ofDays(days.longValue())));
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
            // 载荷不可解析按空上下文处理。
        }
        return result;
    }
}
