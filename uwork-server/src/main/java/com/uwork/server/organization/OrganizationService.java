package com.uwork.server.organization;

import com.uwork.server.admin.AdminAuditWriter;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.audit.AuditService;
import com.uwork.server.auth.dto.SessionPrincipal;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 组织实体与信息面（计划 T02；US-ENT-15 资料面、US-PLT-12 步骤 1~2 的 HTTP 化；§7.4.6/§7.4.7/§7.8）：
 * 建组织仅两条路径——运营建组织（本服务 adminCreate）与建团首购回调链（§7.4.7，T08），无免费空组织入口。
 * 过渡套餐代开＝直接建订阅＋批次＋审计（无订单链、线下收款）；T08 履约写入函数落地前先以私有方法
 * grantLotsForTransition 承载，T08 收敛（计划 T02 纪律）。
 */
@Service
public class OrganizationService {

    private static final ObjectMapper JSON = new ObjectMapper();

    private final JdbcTemplate jdbc;
    private final OrgAccess access;
    private final AuditService audit;
    private final AdminAuditWriter adminAudit;
    private final ClockHolder clock;
    private final TransactionTemplate tx;
    private final OrganizationProvisioning provisioning;

    public OrganizationService(
            JdbcTemplate jdbc,
            OrgAccess access,
            AuditService audit,
            AdminAuditWriter adminAudit,
            ClockHolder clock,
            TransactionTemplate tx,
            OrganizationProvisioning provisioning) {
        this.jdbc = jdbc;
        this.access = access;
        this.audit = audit;
        this.adminAudit = adminAudit;
        this.clock = clock;
        this.tx = tx;
        this.provisioning = provisioning;
    }

    /** GET /api/v1/me/organization：当前会话归属与角色＋成员可见授权模型集摘要（Q-1；无归属空响应）。
     * T13 增：本人当期额度行（period/quota/used/remaining）——客户端组织页「已用/额度」数据源
     * （member 不可读管理面 quota 端点；返回体向后兼容增量字段）。
     * 2026-11-23 审核轮补：成员可见授权能力集摘要 allowed_capability_ids 与策略摘要
     * custom_capability_disabled（§7.4 表登记、阶段 5 Q-1/T-b06——BV-3 内核强制与
     * BV-4/5 界面置灰的数据源；修复前两字段缺失致三层拦截在真实后端下不生效）。 */
    public Map<String, Object> overview(SessionPrincipal me) {
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT m.role, o.id AS org_id, o.name, o.status, o.credit_code,"
                                + " p.allowed_model_ids, p.allowed_capability_ids,"
                                + " p.custom_capability_disabled FROM business_membership m"
                                + " JOIN business_organization o ON o.id = m.organization_id"
                                + " LEFT JOIN business_organization_policy p ON p.organization_id = o.id"
                                + " WHERE m.account_id = ? AND m.status = 'active'"
                                + " AND o.status <> 'dissolved'",
                        me.accountId());
        if (rows.isEmpty()) {
            return new LinkedHashMap<>(); // 无归属空响应
        }
        Map<String, Object> row = rows.get(0);
        Map<String, Object> organization = new LinkedHashMap<>();
        organization.put("id", row.get("org_id"));
        organization.put("name", row.get("name"));
        organization.put("status", row.get("status"));
        organization.put("credit_code", row.get("credit_code"));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("organization", organization);
        result.put("role", row.get("role"));
        Object allowed = row.get("allowed_model_ids");
        if (allowed != null) {
            result.put("allowed_model_ids", parseModelIds(String.valueOf(allowed)));
        }
        Object allowedCapabilities = row.get("allowed_capability_ids");
        if (allowedCapabilities != null) {
            result.put("allowed_capability_ids",
                    parseModelIds(String.valueOf(allowedCapabilities)));
        }
        Object customDisabled = row.get("custom_capability_disabled");
        result.put("custom_capability_disabled",
                Boolean.TRUE.equals(customDisabled)
                        || (customDisabled instanceof Number n && n.intValue() != 0));
        String orgId = String.valueOf(row.get("org_id"));
        String period = java.time.format.DateTimeFormatter.ofPattern("yyyy-MM")
                .format(clock.now().atZone(java.time.ZoneOffset.UTC));
        List<Map<String, Object>> quotaRows = jdbc.queryForList(
                "SELECT period, quota_credits, used_credits FROM"
                        + " business_organization_member_quota WHERE organization_id = ? AND"
                        + " account_id = ? AND period = ?",
                orgId,
                me.accountId(),
                period);
        if (!quotaRows.isEmpty()) {
            Map<String, Object> quotaRow = quotaRows.get(0);
            Map<String, Object> quota = new LinkedHashMap<>();
            quota.put("period", quotaRow.get("period"));
            quota.put("quota_credits", quotaRow.get("quota_credits"));
            quota.put("used_credits", quotaRow.get("used_credits"));
            quota.put("remaining_credits",
                    ((java.math.BigDecimal) quotaRow.get("quota_credits"))
                            .subtract((java.math.BigDecimal) quotaRow.get("used_credits")));
            result.put("quota", quota);
        }
        return result;
    }

    /** GET /api/v1/organizations/{id}：组织详情＋席位三数（有效成员可读）。 */
    public Map<String, Object> detail(SessionPrincipal me, String organizationId) {
        access.requireActiveMember(me, organizationId);
        return detailMap(organizationId);
    }

    /** PATCH /api/v1/organizations/{id}：改名/补信用代码（owner/admin；审计前后值；§7.4.7 P-10）。 */
    public Map<String, Object> updateInfo(
            SessionPrincipal actor, String organizationId, String name, String creditCode) {
        access.requireManager(actor, organizationId);
        if (name == null && creditCode == null) {
            throw new IllegalArgumentException("name/credit_code 至少一个必填");
        }
        String validatedName = validateName(name);
        return tx.execute(
                status -> {
                    Map<String, Object> current = detailMap(organizationId);
                    Map<String, Object> before = new LinkedHashMap<>();
                    before.put("name", current.get("name"));
                    before.put("credit_code", current.get("credit_code"));
                    Map<String, Object> after = new LinkedHashMap<>();
                    after.put(
                            "name", validatedName != null ? validatedName : current.get("name"));
                    after.put(
                            "credit_code",
                            creditCode != null ? creditCode : current.get("credit_code"));
                    jdbc.update(
                            "UPDATE business_organization SET name = ?, credit_code = ? WHERE id = ?",
                            after.get("name"),
                            after.get("credit_code"),
                            organizationId);
                    audit.append(
                            "organization.update",
                            actor.accountId(),
                            null,
                            Map.of("before", before, "after", after));
                    return detailMap(organizationId);
                });
    }

    /** POST /api/v1/admin/organizations：运营建组织（§7.4.6 步骤 1；指定 owner 账号；同名允许）。 */
    public Map<String, Object> adminCreate(
            String operator, String name, String creditCode, String ownerAccountId) {
        String validatedName = validateName(name);
        if (validatedName == null) {
            throw new IllegalArgumentException("name 必填");
        }
        if (ownerAccountId == null || ownerAccountId.isBlank()) {
            throw new IllegalArgumentException("owner_account_id 必填（组织必须有在任 owner）");
        }
        Integer accountCount =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_account WHERE id = ?",
                        Integer.class,
                        ownerAccountId);
        if (accountCount == null || accountCount == 0) {
            throw new ApiException(
                    ApiError.ORG_NOT_FOUND,
                    HttpStatus.NOT_FOUND,
                    "指定 owner 账号不存在（歧义处置留痕：无 ACCOUNT_NOT_FOUND 登记码，复用 ORG_NOT_FOUND）");
        }
        Boolean occupied =
                jdbc.queryForObject(
                        "SELECT COUNT(*) > 0 FROM business_membership WHERE account_id = ?"
                                + " AND status IN ('active','suspended','leaving')",
                        Boolean.class,
                        ownerAccountId);
        if (Boolean.TRUE.equals(occupied)) {
            // 组织-5：显式错误码（uq_membership_one_org_per_account 唯一索引兜底）
            throw new ApiException(
                    ApiError.ACCOUNT_ALREADY_IN_ORGANIZATION,
                    HttpStatus.CONFLICT,
                    "指定 owner 账号已归属其他组织（P-3 单归属）");
        }
        return tx.execute(
                status -> {
                    String orgId = ShortId.next();
                    jdbc.update(
                            "INSERT INTO business_organization (id, name, credit_code,"
                                    + " owner_account_id, status) VALUES (?, ?, ?, ?, 'active')",
                            orgId,
                            validatedName,
                            creditCode,
                            ownerAccountId);
                    jdbc.update(
                            "INSERT INTO business_membership (id, organization_id, account_id, role,"
                                    + " status, membership_version, joined_at) VALUES"
                                    + " (?, ?, ?, 'owner', 'active', 1, ?)",
                            ShortId.next(),
                            orgId,
                            ownerAccountId,
                            Timestamp.from(clock.now()));
                    adminAudit.write(
                            "organization.create",
                            "organization",
                            orgId,
                            null,
                            Map.of("name", validatedName, "owner_account_id", ownerAccountId));
                    Map<String, Object> result = new LinkedHashMap<>();
                    result.put("id", orgId);
                    result.put("name", validatedName);
                    result.put("status", "active");
                    result.put("credit_code", creditCode);
                    return result;
                });
    }

    /**
     * POST /api/v1/admin/organizations/{id}/subscriptions/grant：过渡套餐代开（§7.4.6 步骤 2；
     * 直接建订阅＋批次＋审计，无订单链、线下收款、不入月度订单收入——Q-5）。席位权威＝plan_version.seat_count
     * （P-4；请求 seats 仅入审计）。已有 active/past_due 订阅时幂等回读不重复发放（歧义处置留痕）。
     */
    public Map<String, Object> grantTransitionPlan(
            String operator, String organizationId, String planVersionId, Integer seatsRequested) {
        access.requireOrganizationExists(organizationId);
        Map<String, Object> version = findPublishedOrganizationVersion(planVersionId);
        BigDecimal existing =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_subscription WHERE owner_type = 'organization'"
                                + " AND owner_id = ? AND status IN ('active','past_due')",
                        BigDecimal.class,
                        organizationId);
        if (existing != null && existing.signum() > 0) {
            // 幂等回读：不重复发批次、不撞 uq_subscription_active（T08 履约幂等语义收敛前的保守处理）
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("subscription", currentSubscriptionSummary(organizationId));
            result.put("seats", Map.of("total", access.effectiveSeats(organizationId)));
            result.put("replayed", true);
            adminAudit.write(
                    "organization.grant_transition",
                    "organization",
                    organizationId,
                    null,
                    Map.of("replayed", true, "plan_version_id", String.valueOf(planVersionId)));
            return result;
        }
        Number seatValue = (Number) version.get("seat_count");
        int seatCount = seatValue == null ? 0 : seatValue.intValue();
        return tx.execute(
                status ->
                        grantTransitionInTx(
                                organizationId,
                                planVersionId,
                                version,
                                seatsRequested,
                                seatCount));
    }

    /** GET /api/v1/organizations/{id}/subscription：当前订阅卡（版本/席位/周期/auto_renew/到期；owner/admin）；空态＝canceled 最新行或 404 ORG_SUBSCRIPTION_NOT_FOUND（§5.3 整改登记）。 */
    public Map<String, Object> subscriptionDetail(SessionPrincipal actor, String organizationId) {
        access.requireManager(actor, organizationId);
        List<Map<String, Object>> subRows = jdbc.queryForList(
                "SELECT s.id, s.status, s.period_start, s.period_end, s.auto_renew, s.revision,"
                        + " pv.id AS plan_version_id, pv.seat_count, pv.billing_cycle, pv.price"
                        + " FROM business_subscription s JOIN business_plan_version pv ON pv.id ="
                        + " s.plan_version_id WHERE s.owner_type = 'organization' AND s.owner_id = ?"
                        + " ORDER BY s.period_end DESC LIMIT 1",
                organizationId);
        // 空态语义（§5.3 整改登记；整改 F-10）：存在 canceled 订阅行→返回最新行（存续态与续费引导）；
        // 无任何订阅行→404 ORG_SUBSCRIPTION_NOT_FOUND（不再以查询异常冒充 500）
        if (subRows.isEmpty()) {
            throw new ApiException(
                    ApiError.ORG_SUBSCRIPTION_NOT_FOUND,
                    HttpStatus.NOT_FOUND,
                    "组织无任何订阅行");
        }
        Map<String, Object> row = subRows.get(0);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", row.get("id"));
        result.put("status", row.get("status"));
        result.put("plan_version_id", row.get("plan_version_id"));
        result.put("billing_cycle", row.get("billing_cycle"));
        result.put("price", row.get("price"));
        result.put("seats", ((Number) row.get("seat_count")).intValue());
        result.put("period_start", row.get("period_start"));
        result.put("period_end", row.get("period_end"));
        Object autoRenew = row.get("auto_renew");
        result.put("auto_renew", Boolean.TRUE.equals(autoRenew)
                || (autoRenew instanceof Number n && n.intValue() != 0));
        result.put("revision", row.get("revision"));
        return result;
    }

    /** PATCH /api/v1/organizations/{id}/subscription/auto-renew：开关（owner/admin；审计前后值）。 */
    public Map<String, Object> setAutoRenew(SessionPrincipal actor, String organizationId, boolean enabled) {
        access.requireManager(actor, organizationId);
        Boolean previous = jdbc.queryForObject(
                "SELECT auto_renew <> 0 FROM business_subscription WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                Boolean.class,
                organizationId);
        if (previous == null) {
            throw new ApiException(ApiError.ORG_NOT_FOUND, HttpStatus.NOT_FOUND, "组织无在期订阅");
        }
        jdbc.update(
                "UPDATE business_subscription SET auto_renew = ? WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                enabled ? 1 : 0,
                organizationId);
        audit.append(
                "subscription.auto_renew",
                actor.accountId(),
                null,
                Map.of("organization_id", organizationId,
                        "before", Map.of("auto_renew", previous),
                        "after", Map.of("auto_renew", enabled)));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("auto_renew", enabled);
        return result;
    }

    /** POST /api/v1/organizations/{id}/subscription/cancel：退订（权益保留至 period_end；无退款路径）。 */
    public Map<String, Object> cancelSubscription(SessionPrincipal actor, String organizationId) {
        access.requireManager(actor, organizationId);
        jdbc.update(
                "UPDATE business_subscription SET auto_renew = 0 WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                organizationId);
        audit.append(
                "subscription.cancel",
                actor.accountId(),
                null,
                Map.of("organization_id", organizationId, "effect", "权益保留至 period_end"));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("status", "cancel_requested");
        result.put("note", "权益保留至当前周期结束，到期后 0 席位存续（无退款路径）");
        return result;
    }

    /** POST .../suspend · /restore（§7.11 方案 A 配套端点，Q-1 登记；operator＋审计）。 */
    public Map<String, Object> suspend(String operator, String organizationId) {
        return setStatus(operator, organizationId, "suspended", "organization.suspend");
    }

    public Map<String, Object> restore(String operator, String organizationId) {
        return setStatus(operator, organizationId, "active", "organization.restore");
    }

    // ===== 内部装配 =====

    private Map<String, Object> grantTransitionInTx(
            String organizationId,
            String planVersionId,
            Map<String, Object> version,
            Integer seatsRequested,
            int seatCount) {
        String subscriptionId = ShortId.next();
        Instant now = clock.now();
        Instant periodEnd =
                "yearly".equals(version.get("billing_cycle"))
                        ? now.plus(Duration.ofDays(365))
                        : now.plus(Duration.ofDays(30));
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_version_id,"
                        + " status, period_start, period_end, auto_renew) VALUES"
                        + " (?, 'organization', ?, ?, 'active', ?, ?, 0)",
                subscriptionId,
                organizationId,
                planVersionId,
                Timestamp.from(now),
                Timestamp.from(periodEnd));
        // T08 收敛：批次写入复用 OrganizationProvisioning（幂等键 transition:{subscriptionId}:{kind}
        // 已随 T08 在 §5.5.1 补登记；T02 私有承载删除）
        provisioning.grantTransitionLot(
                subscriptionId,
                organizationId,
                "first",
                (BigDecimal) version.get("credits_included"),
                daysFromNow((Number) version.get("validity_days")));
        BigDecimal bonus = (BigDecimal) version.get("bonus_credits");
        if (bonus != null && bonus.signum() > 0) {
            provisioning.grantTransitionLot(
                    subscriptionId, organizationId, "bonus", bonus, daysFromNow(30));
        }
        jdbc.update(
                "INSERT INTO business_billing_subject (owner_type, owner_id)"
                        + " VALUES ('organization', ?) ON DUPLICATE KEY UPDATE owner_id = VALUES(owner_id)",
                organizationId);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("plan_version_id", String.valueOf(planVersionId));
        after.put("seats_total", seatCount);
        after.put("requested_seats", seatsRequested == null ? seatCount : seatsRequested);
        after.put("subscription_id", subscriptionId);
        adminAudit.write("organization.grant_transition", "organization", organizationId, null, after);
        Map<String, Object> result = new LinkedHashMap<>();
        Map<String, Object> subscription = new LinkedHashMap<>();
        subscription.put("id", subscriptionId);
        subscription.put("status", "active");
        subscription.put("period_end", Timestamp.from(periodEnd).toInstant().toString());
        result.put("subscription", subscription);
        result.put("seats", Map.of("total", seatCount));
        result.put("replayed", false);
        return result;
    }

    private Map<String, Object> setStatus(
            String operator, String organizationId, String target, String action) {
        access.requireOrganizationExists(organizationId);
        String previous =
                jdbc.queryForObject(
                        "SELECT status FROM business_organization WHERE id = ?",
                        String.class,
                        organizationId);
        jdbc.update(
                "UPDATE business_organization SET status = ? WHERE id = ?", target, organizationId);
        adminAudit.write(
                action,
                "organization",
                organizationId,
                Map.of("status", previous),
                Map.of("status", target));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", organizationId);
        result.put("status", target);
        return result;
    }

    private Map<String, Object> detailMap(String organizationId) {
        Map<String, Object> row =
                jdbc.queryForMap(
                        "SELECT id, name, credit_code, status FROM business_organization WHERE id = ?",
                        organizationId);
        Map<String, Object> seats = new LinkedHashMap<>();
        seats.put("total", access.effectiveSeats(organizationId));
        seats.put("active_used", access.activeMemberCount(organizationId));
        seats.put("pending_invitations", access.pendingInvitationCount(organizationId));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", row.get("id"));
        result.put("name", row.get("name"));
        result.put("credit_code", row.get("credit_code"));
        result.put("status", row.get("status"));
        result.put("seats", seats);
        return result;
    }

    private Map<String, Object> currentSubscriptionSummary(String organizationId) {
        Map<String, Object> row =
                jdbc.queryForMap(
                        "SELECT id, status, period_end FROM business_subscription"
                                + " WHERE owner_type = 'organization' AND owner_id = ?"
                                + " AND status IN ('active','past_due')",
                        organizationId);
        Map<String, Object> subscription = new LinkedHashMap<>();
        subscription.put("id", row.get("id"));
        subscription.put("status", row.get("status"));
        Object periodEnd = row.get("period_end");
        subscription.put(
                "period_end", periodEnd == null ? null : periodEnd.toString());
        return subscription;
    }

    private Map<String, Object> findPublishedOrganizationVersion(String planVersionId) {
        if (planVersionId == null || planVersionId.isBlank()) {
            throw new IllegalArgumentException("plan_version_id 必填");
        }
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT pv.id, pv.billing_cycle, pv.credits_included, pv.bonus_credits,"
                                + " pv.validity_days, pv.seat_count FROM business_plan_version pv"
                                + " JOIN business_plan p ON p.id = pv.plan_id"
                                + " WHERE pv.id = ? AND pv.status = 'published' AND p.audience = 'organization'",
                        planVersionId);
        if (rows.isEmpty()) {
            throw new ApiException(
                    ApiError.ORG_NOT_FOUND,
                    HttpStatus.NOT_FOUND,
                    "套餐版本不存在、未发布或非组织受众（歧义处置留痕：复用 ORG_NOT_FOUND，无专用登记码）");
        }
        Map<String, Object> version = rows.get(0);
        String cycle = String.valueOf(version.get("billing_cycle"));
        if ("one_time".equals(cycle)) {
            throw new IllegalArgumentException("一次性充值包不适用订阅代开");
        }
        return version;
    }

    private Timestamp daysFromNow(Number days) {
        if (days == null) {
            return null;
        }
        return Timestamp.from(clock.now().plus(Duration.ofDays(days.longValue())));
    }

    /** 组织名称校验（P-10：仅长度/字符集，1~128 字符、拒绝控制字符；不做内容审核）。 */
    private String validateName(String name) {
        if (name == null) {
            return null;
        }
        String trimmed = name.trim();
        if (trimmed.isEmpty() || trimmed.length() > 128) {
            throw new ApiException(
                    ApiError.ORG_NAME_INVALID, HttpStatus.BAD_REQUEST, "组织名称须为 1~128 字符");
        }
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (Character.isISOControl(c) || c == 0x7F) {
                throw new ApiException(
                        ApiError.ORG_NAME_INVALID, HttpStatus.BAD_REQUEST, "组织名称含非法控制字符");
            }
        }
        return trimmed;
    }

    private List<String> parseModelIds(String json) {
        try {
            JsonNode root = JSON.readTree(json);
            if (!root.isArray()) {
                return List.of();
            }
            java.util.List<String> ids = new java.util.ArrayList<>();
            for (JsonNode entry : root) {
                ids.add(entry.asString());
            }
            return ids;
        } catch (Exception e) {
            return List.of();
        }
    }
}
