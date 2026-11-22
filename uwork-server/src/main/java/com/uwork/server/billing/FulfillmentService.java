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

    /** 批次发放（幂等键 order_id:lot_kind；写入收敛至 OrganizationProvisioning.grantPurchaseLots）。 */
    private void grantLots(
            String ownerType, String ownerId, Map<String, Object> order, Map<String, Object> version) {
        if (!"organization".equals(ownerType)) {
            throw new IllegalStateException("个人主体订单批次发放随阶段 5 个人购买面落地");
        }
        provisioning.grantPurchaseLots(ownerId, String.valueOf(order.get("id")), version);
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
