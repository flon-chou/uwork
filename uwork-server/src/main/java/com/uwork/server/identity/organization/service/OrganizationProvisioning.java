package com.uwork.server.identity.organization.service;

import com.uwork.server.commerce.plan.dao.PlanRepository;
import com.uwork.server.common.AuditPort;
import com.uwork.server.commerce.billing.service.IdempotencyKeys;
import com.uwork.server.commerce.plan.dao.PlanRepository.PlanSnapshotRow;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/** 组织权益写入：建团、订单与过渡代开的订阅和积分批次均引用套餐快照。 */
@Service
public class OrganizationProvisioning implements com.uwork.server.commerce.model.OrganizationProvisioningPort {

    private final JdbcTemplate jdbc;
    private final AuditPort audit;
    private final ClockHolder clock;

    public OrganizationProvisioning(JdbcTemplate jdbc, AuditPort audit, ClockHolder clock) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.clock = clock;
    }

    public String provisionFromFirstPurchase(
            String purchaser, Map<String, Object> context, PlanSnapshotRow snapshot, String orderId) {
        Boolean occupied = jdbc.queryForObject(
                "SELECT COUNT(*) > 0 FROM business_membership WHERE account_id = ?"
                        + " AND status IN ('active','suspended','leaving')",
                Boolean.class,
                purchaser);
        if (Boolean.TRUE.equals(occupied)) {
            return "account_already_in_organization";
        }
        String organizationName = String.valueOf(context.get("organization_name"));
        Instant now = clock.now();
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
        createSubscription(orgId, snapshot, now);
        grantPurchaseLots(orgId, orderId, snapshot);
        audit.append(
                "organization.create",
                purchaser,
                null,
                Map.of("organization_id", orgId, "name", organizationName,
                        "source", "first_purchase"));
        audit.append(
                "subscription.fulfilled",
                purchaser,
                null,
                Map.of("organization_id", orgId, "order_id", orderId, "order_type", "first"));
        return null;
    }

    public void grantTransitionLot(
            String subscriptionId,
            String organizationId,
            String kind,
            BigDecimal credits,
            Timestamp expiresAt,
            String snapshotId) {
        if (credits == null || credits.signum() <= 0) {
            return;
        }
        grantLot("organization", organizationId, "transition:" + subscriptionId + ":" + kind,
                credits, expiresAt, snapshotId);
    }

    public void grantPurchaseLots(
            String organizationId, String orderId, PlanSnapshotRow snapshot) {
        Timestamp expiry = validityExpiry(snapshot.validityDays());
        grantLot("organization", organizationId,
                IdempotencyKeys.orderGrant(orderId, "first"),
                snapshot.creditsIncluded(), expiry, snapshot.id());
        BigDecimal bonus = snapshot.bonusCredits();
        if (bonus != null && bonus.signum() > 0) {
            grantLot("organization", organizationId,
                    IdempotencyKeys.orderGrant(orderId, "bonus"), bonus,
                    Timestamp.from(clock.now().plus(Duration.ofDays(30))), snapshot.id());
        }
    }

    public void createSubscription(String organizationId, PlanSnapshotRow snapshot, Instant now) {
        Instant periodEnd = "yearly".equals(snapshot.billingCycle())
                ? now.plus(Duration.ofDays(365))
                : now.plus(Duration.ofDays(30));
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_snapshot_id,"
                        + " status, period_start, period_end, auto_renew) VALUES (?,"
                        + " 'organization', ?, ?, 'active', ?, ?, 0)",
                ShortId.next(),
                organizationId,
                snapshot.id(),
                Timestamp.from(now),
                Timestamp.from(periodEnd));
    }

    private void grantLot(
            String ownerType,
            String ownerId,
            String idempotencyKey,
            BigDecimal credits,
            Timestamp expiresAt,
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
        String source = idempotencyKey.startsWith("transition:") ? "grant" : "purchase";
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, status, expires_at, rate_snapshot, plan_snapshot_id) VALUES"
                        + " (?, ?, ?, ?, ?, ?, 'active', ?, '{}', ?)",
                lotId,
                ownerType,
                ownerId,
                source,
                credits,
                credits,
                expiresAt,
                snapshotId);
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                        + " entry_type, delta, balance_after, ref_type, ref_id, rate_version,"
                        + " idempotency_key) VALUES (?, ?, ?, 'grant', ?, ?, ?, ?, 1, ?)",
                lotId,
                ownerType,
                ownerId,
                credits,
                credits,
                idempotencyKey.startsWith("transition:") ? "transition_grant" : "order",
                idempotencyKey.startsWith("transition:")
                        ? ownerId
                        : idempotencyKey.substring(0, idempotencyKey.lastIndexOf(':')),
                idempotencyKey);
    }

    private Timestamp validityExpiry(Integer days) {
        if (days == null) {
            return null;
        }
        return Timestamp.from(clock.now().plus(Duration.ofDays(days.longValue())));
    }
}
