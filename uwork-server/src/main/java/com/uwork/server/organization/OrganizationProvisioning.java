package com.uwork.server.organization;

import com.uwork.server.audit.AuditService;
import com.uwork.server.billing.IdempotencyKeys;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 组织供给写入（计划 T08；§7.4.7 建团分支＋§7.4.6 过渡代开收敛）：
 * 建团首购（组织+owner+订阅+批次同事务）与过渡套餐代开批次共用同一写入函数族；
 * 批次幂等键＝order_id:lot_kind（订单链）或 transition:{subscription_id}:{kind}（管理面，
 * §5.5.1 登记）。由 billing.FulfillmentService 在回调事务内调用（billing→organization 单向）。
 */
@Service
public class OrganizationProvisioning {

    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final ClockHolder clock;

    public OrganizationProvisioning(JdbcTemplate jdbc, AuditService audit, ClockHolder clock) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.clock = clock;
    }

    /** 建团（§7.4.7 回调事务内）：组织＋owner 成员关系＋计费主体＋订阅＋首购批次＋双事件审计。 */
    public String provisionFromFirstPurchase(
            String purchaser, Map<String, Object> context, Map<String, Object> version, String orderId) {
        Boolean occupied = jdbc.queryForObject(
                "SELECT COUNT(*) > 0 FROM business_membership WHERE account_id = ?"
                        + " AND status IN ('active','suspended','leaving')",
                Boolean.class,
                purchaser);
        if (Boolean.TRUE.equals(occupied)) {
            return "account_already_in_organization"; // 回调窗口单归属双校验（P-3/HAZARD-25）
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
        createSubscription(orgId, version, now);
        grantPurchaseLots(orgId, orderId, version);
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

    /** 过渡代开批次（T02 私有承载收敛至此；幂等键 transition:{subscriptionId}:{kind}）。 */
    public void grantTransitionLot(
            String subscriptionId,
            String organizationId,
            String kind,
            BigDecimal credits,
            Timestamp expiresAt) {
        if (credits == null || credits.signum() <= 0) {
            return;
        }
        grantLot("organization", organizationId, "transition:" + subscriptionId + ":" + kind,
                credits, expiresAt);
    }

    /** 订单批次（幂等键 order_id:lot_kind；source='purchase'）。 */
    public void grantPurchaseLots(String organizationId, String orderId, Map<String, Object> version) {
        Timestamp expiry = validityExpiry(version.get("validity_days"));
        grantLot("organization", organizationId,
                IdempotencyKeys.orderGrant(orderId, "first"),
                (BigDecimal) version.get("credits_included"), expiry);
        BigDecimal bonus = (BigDecimal) version.get("bonus_credits");
        if (bonus != null && bonus.signum() > 0) {
            grantLot("organization", organizationId,
                IdempotencyKeys.orderGrant(orderId, "bonus"), bonus,
                    Timestamp.from(clock.now().plus(Duration.ofDays(30))));
        }
    }

    public void createSubscription(String organizationId, Map<String, Object> version, Instant now) {
        Instant periodEnd = "yearly".equals(version.get("billing_cycle"))
                ? now.plus(Duration.ofDays(365))
                : now.plus(Duration.ofDays(30));
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_version_id,"
                        + " status, period_start, period_end, auto_renew) VALUES (?,"
                        + " 'organization', ?, ?, 'active', ?, ?, 0)",
                ShortId.next(),
                organizationId,
                version.get("id"),
                Timestamp.from(now),
                Timestamp.from(periodEnd));
    }

    private void grantLot(
            String ownerType,
            String ownerId,
            String idempotencyKey,
            BigDecimal credits,
            Timestamp expiresAt) {
        if (credits == null || credits.signum() <= 0) {
            return; // 零额批次不落行（CHECK amount>0；如 credits_included=0 的基线版本）
        }
        Integer existing = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                Integer.class,
                idempotencyKey);
        if (existing != null && existing > 0) {
            return; // 幂等：重复回调/重复代开不重复发批次
        }
        String lotId = ShortId.next();
        String source = idempotencyKey.startsWith("transition:") ? "grant" : "purchase";
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, status, expires_at, rate_snapshot) VALUES (?, ?, ?, ?,"
                        + " ?, ?, 'active', ?, '{}')",
                lotId,
                ownerType,
                ownerId,
                source,
                credits,
                credits,
                expiresAt);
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
                        ? ownerId // 代开无订单行，ref=组织锚定（审计可查）
                        : idempotencyKey.substring(0, idempotencyKey.lastIndexOf(':')),
                idempotencyKey);
    }

    private Timestamp validityExpiry(Object days) {
        if (days == null) {
            return null;
        }
        return Timestamp.from(clock.now().plus(Duration.ofDays(((Number) days).longValue())));
    }
}
