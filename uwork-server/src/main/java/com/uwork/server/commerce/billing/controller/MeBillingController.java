package com.uwork.server.commerce.billing.controller;

import com.uwork.server.commerce.billing.dto.RoundLedgerItem;
import com.uwork.server.commerce.billing.dto.RoundLedgerView;
import com.uwork.server.commerce.billing.dto.RoundReadResponse;
import com.uwork.server.commerce.billing.model.SettleBatchDO;
import com.uwork.server.commerce.billing.service.LedgerService;
import com.uwork.server.commerce.billing.service.RoundService;
import com.uwork.server.commerce.billing.service.SubscriptionRenewalPolicy;
import com.uwork.server.identity.organization.service.OrganizationService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.platform.audit.service.AuditService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 个人计费面端点（§5.9 2026-11-23 阶段 5 Q-1 裁定登记；计划 T-d01/T-d02；落位 P-6）：
 * 本人登录态。只读半边：GET /api/v1/me/balance＝余额＋有效批次摘要（US-CLI-43 余额卡数据源，
 * 主体解析与消费链同源——有效 lot＝active 且未过期）；GET /api/v1/me/ledger＝流水分页，行含
 * 精度标注 precision（estimated 在途估算/final 最终实测，consume 行按关联 usage 记录映射）
 * 与类型区分（grant/consume/expire/adjust；platform_covered 尾差自 settle 批次单列，不混入
 * 消费——平台承担不生成用户流水，§5.5.1）。订阅半边（§5.3 2026-11-23 登记）：GET
 * /api/v1/me/subscription 订阅卡（空态沿组织侧先例：canceled 行返回最新行、无行 404
 * SUBSCRIPTION_NOT_FOUND）、PATCH auto-renew 开关即时落库＋审计、POST cancel 退订＝权益保留
 * 至 period_end（无退款路径，全平台口径）。
 */
@RestController
public class MeBillingController {

    private final SessionResolver sessionAuth;
    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final RoundService rounds;

    public MeBillingController(
            SessionResolver sessionAuth,
            JdbcTemplate jdbc,
            AuditService audit,
            RoundService rounds) {
        this.sessionAuth = sessionAuth;
        this.jdbc = jdbc;
        this.audit = audit;
        this.rounds = rounds;
    }

    @GetMapping("/api/v1/me/balance")
    public Map<String, Object> balance(
            @RequestHeader(value = "Authorization", required = false) String authorization) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
        // 有效批次（与 LedgerService.lockEffective 同口径：active＋未过期＋剩余>0，FIFO 序）
        List<Map<String, Object>> lots = jdbc.queryForList(
                "SELECT id, source, remaining, expires_at, plan_snapshot_id FROM business_credit_lot"
                        + " WHERE owner_type = 'account' AND owner_id = ? AND status = 'active'"
                        + " AND remaining > 0 AND (expires_at IS NULL OR expires_at > NOW(6))"
                        + " ORDER BY expires_at IS NULL, expires_at, created_at, id",
                me.accountId());
        java.math.BigDecimal balance = java.math.BigDecimal.ZERO;
        for (Map<String, Object> lot : lots) {
            balance = balance.add((java.math.BigDecimal) lot.get("remaining"));
        }
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("account_id", me.accountId());
        view.put("balance", balance);
        view.put("lots", lots.stream().map(lot -> {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("lot_id", lot.get("id"));
            item.put("source", lot.get("source"));
            item.put("remaining", lot.get("remaining"));
            item.put("expires_at", lot.get("expires_at"));
            item.put("plan_snapshot_id", lot.get("plan_snapshot_id"));
            return item;
        }).toList());
        return view;
    }

    /**
     * 轮读（GET /api/v1/me/billing/rounds/{reply_id}；§5.6 2026-11-29 聊天窗口重设计登记）：
     * 鉴权 account/device（含组织成员资格校验）在 RoundService.round；next_poll_after_ms 为可空
     * Long——open/closing 返回轮询间隔（初版 open 2s、closing 5s 产品常量），closed 返回 null。
     * 只读投影：observed 汇总 gateway call observed_credits，precision_summary 按
     * measured/estimated/unknown 映射 final/estimated/mixed/unknown。
     */
    @GetMapping("/api/v1/me/billing/rounds/{reply_id}")
    public RoundReadResponse round(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("reply_id") String replyId) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
        SettleBatchDO row = rounds.round(me, replyId);
        boolean closed = "closed".equals(row.status());
        Long nextPoll = closed
                ? null
                : ("closing".equals(row.status())
                        ? RoundService.POLL_CLOSING_MS
                        : RoundService.POLL_OPEN_MS);
        return new RoundReadResponse(
                row.replyId(),
                row.sessionId(),
                row.roundKind(),
                row.status(),
                row.executionState(),
                row.stateVersion(),
                row.stopReason(),
                row.finishedReason(),
                row.expiresAt(),
                row.closingSince(),
                row.settledAt(),
                rounds.observedCredits(replyId),
                row.accruedCredits(),
                row.settledCredits(),
                row.platformCoveredCredits(),
                rounds.sumEffectiveBalance(row.ownerType(), row.ownerId()),
                rounds.effectiveQuotaSnapshot(row.ownerType(), row.ownerId(), me.accountId()),
                rounds.precisionSummary(replyId),
                row.rateVersion(),
                row.rulesVersion(),
                row.lastActivityAt(),
                nextPoll);
    }

    /**
     * 流水分页账本（§5.9 2026-11-23 登记）；2026-11-29 聊天窗口重设计扩展：请求带 reply_id 时
     * 改返 RoundLedgerView（个人按 account+reply 过滤现有账本；组织 member 只看本人 usage、
     * 不摊平台尾差；组织 owner/admin 看组织全部 usage＋platform_covered 尾差行；角色取
     * business_membership.role，非成员 404）。未提供 reply_id 保留现有分页响应，不破坏计费页。
     */
    @GetMapping("/api/v1/me/ledger")
    public Object ledger(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestParam(value = "page", defaultValue = "0") int page,
            @RequestParam(value = "size", defaultValue = "20") int size,
            @RequestParam(value = "reply_id", required = false) String replyId) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
        if (replyId != null && !replyId.isBlank()) {
            return roundLedger(me, replyId);
        }
        int safeSize = Math.min(Math.max(size, 1), 100);
        int safePage = Math.max(page, 0);
        String accountId = me.accountId();
        // 账本流水（append-only，只读）∪ 尾差行（settle 批次 platform_covered>0，单列不混入消费）
        String union =
                "SELECT t.* FROM ("
                        + " SELECT e.created_at AS occurred_at, e.entry_type AS type,"
                        + " e.delta AS credits, e.lot_id, e.ref_type, e.ref_id,"
                        + " CASE WHEN e.entry_type = 'consume' AND EXISTS (SELECT 1 FROM"
                        + " business_usage_record u WHERE u.request_id = e.ref_id"
                        + " AND u.`precision` = 'estimated') THEN 'estimated' ELSE 'final' END"
                        + " AS `precision` FROM business_credit_ledger_entry e"
                        + " WHERE e.owner_type = 'account' AND e.owner_id = ?"
                        + " UNION ALL"
                        + " SELECT COALESCE(b.settled_at, b.opened_at) AS occurred_at,"
                        + " 'platform_covered' AS type, b.platform_covered_credits AS credits,"
                        + " NULL AS lot_id, 'settle_batch' AS ref_type, b.reply_id AS ref_id,"
                        + " 'final' AS `precision` FROM business_settle_batch b"
                        + " WHERE b.owner_type = 'account' AND b.owner_id = ?"
                        + " AND b.platform_covered_credits > 0"
                        + ") t ORDER BY t.occurred_at DESC, t.ref_id DESC LIMIT ? OFFSET ?";
        List<Map<String, Object>> items = jdbc.queryForList(
                union, accountId, accountId, safeSize, safePage * safeSize);
        Long total = jdbc.queryForObject(
                "SELECT (SELECT COUNT(*) FROM business_credit_ledger_entry WHERE owner_type ="
                        + " 'account' AND owner_id = ?) + (SELECT COUNT(*) FROM"
                        + " business_settle_batch WHERE owner_type = 'account' AND owner_id = ?"
                        + " AND platform_covered_credits > 0)",
                Long.class,
                accountId,
                accountId);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("page", safePage);
        view.put("size", safeSize);
        view.put("total", total == null ? 0 : total);
        view.put("items", items);
        return view;
    }

    /**
     * 轮次账本视图（§5.9 2026-11-29 聊天窗口重设计扩展登记）：
     * 个人（account 主体）＝按 account+reply 过滤现有账本（consume 行＋platform_covered 尾差行）；
     * 组织 member＝只看本人 usage（gateway call account_id=me），不摊平台尾差；
     * 组织 owner/admin＝组织全部 usage＋platform_covered 尾差行。角色取
     * business_membership.role（active 行），非成员 404。每项保留 precision（estimated 不当 final：
     * measured→final、estimated→estimated、unknown→unknown）。
     */
    private RoundLedgerView roundLedger(SessionPrincipal me, String replyId) {
        // 批次定位与鉴权（account/device、组织有效成员资格）复用轮读同一服务入口
        // （§5.6：transition/close/round/ledger 均校验 account/device）；dao 不入 controller（架构门）
        SettleBatchDO batch = rounds.round(me, replyId);
        String scope;
        java.math.BigDecimal platformCovered;
        boolean includeTail;
        if ("organization".equals(batch.ownerType())) {
            // 角色取 business_membership.role；非成员/非 active 一律 404（不泄露组织轮存在性）
            List<String> roles = jdbc.queryForList(
                    "SELECT role FROM business_membership WHERE organization_id = ?"
                            + " AND account_id = ? AND status = 'active'",
                    String.class,
                    batch.ownerId(),
                    me.accountId());
            if (roles.isEmpty()) {
                throw notFound("轮不存在或不属于当前账号");
            }
            String role = roles.get(0);
            boolean privileged = "owner".equals(role) || "admin".equals(role);
            scope = privileged ? "organization_owner" : "organization_member";
            includeTail = privileged; // member 不摊平台尾差
            platformCovered = privileged
                    ? batch.platformCoveredCredits()
                    : java.math.BigDecimal.ZERO;
        } else {
            scope = "personal";
            includeTail = true;
            platformCovered = batch.platformCoveredCredits();
        }
        // usage 行＝轮内单次调用明细（member 侧 join gateway call 限定 account_id=me 只看本人 usage）
        String usageSql = "SELECT u.request_id, u.model_id, u.`precision`, u.charged_credits"
                + " FROM business_usage_record u"
                + ("organization_member".equals(scope)
                        ? " JOIN business_gateway_call_record c ON c.request_id = u.request_id"
                                + " AND c.retry_seq = u.retry_seq AND c.reply_id = u.reply_id"
                                + " AND c.account_id = ?"
                        : "")
                + " WHERE u.reply_id = ? ORDER BY u.created_at, u.seq, u.request_id";
        List<RoundLedgerItem> items = new ArrayList<>();
        if ("organization_member".equals(scope)) {
            items.addAll(jdbc.query(
                    usageSql,
                    (rs, i) -> new RoundLedgerItem(
                            rs.getString(1),
                            rs.getString(2),
                            precisionOf(rs.getString(3)),
                            rs.getBigDecimal(4),
                            "consume"),
                    me.accountId(),
                    replyId));
        } else {
            items.addAll(jdbc.query(
                    usageSql,
                    (rs, i) -> new RoundLedgerItem(
                            rs.getString(1),
                            rs.getString(2),
                            precisionOf(rs.getString(3)),
                            rs.getBigDecimal(4),
                            "consume"),
                    replyId));
        }
        // platform_covered 尾差行（个人与组织 owner/admin 视图含；单列不混入消费，§5.5.1）
        if (includeTail && batch.platformCoveredCredits().signum() > 0) {
            items.add(new RoundLedgerItem(
                    null,
                    null,
                    "final",
                    batch.platformCoveredCredits(),
                    "platform_covered"));
        }
        return new RoundLedgerView(replyId, scope, items, platformCovered);
    }

    /** usage precision → 账本 precision（estimated 不当 final；unknown 不冒充）。 */
    private static String precisionOf(String precision) {
        if ("measured".equals(precision)) {
            return "final";
        }
        if ("estimated".equals(precision)) {
            return "estimated";
        }
        return "unknown";
    }

    /** 轮账本 404（跨账号/轮不存在/非成员同形，不区分泄露存在性）。 */
    private ApiException notFound(String detail) {
        return new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.NOT_FOUND, detail);
    }

    // ===== 个人订阅读取与退订面（§5.3 2026-11-23 登记；组织侧 OrganizationService 同口径）=====

    /** GET /api/v1/me/subscription：当前订阅卡（版本/周期/auto_renew/到期）。 */
    @GetMapping("/api/v1/me/subscription")
    public Map<String, Object> subscription(
            @RequestHeader(value = "Authorization", required = false) String authorization) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT s.id, s.status, s.period_start, s.period_end, s.auto_renew, s.revision,"
                        + " s.plan_snapshot_id, ps.plan_id, ps.code, ps.name, ps.billing_cycle,"
                        + " ps.price, ps.currency, ps.credits_included, ps.bonus_credits,"
                        + " ps.validity_days, ps.seat_count FROM"
                        + " business_subscription s JOIN business_plan_snapshot ps ON ps.id ="
                        + " s.plan_snapshot_id WHERE s.owner_type = 'account' AND s.owner_id = ?"
                        + " ORDER BY s.period_end DESC LIMIT 1",
                me.accountId());
        // 空态语义（§5.3 沿组织侧先例）：canceled 行→返回最新行（存续态渲染）；无行→404
        if (rows.isEmpty()) {
            throw new ApiException(
                    ApiError.SUBSCRIPTION_NOT_FOUND,
                    HttpStatus.NOT_FOUND,
                    "账号无任何订阅行");
        }
        Map<String, Object> row = rows.get(0);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", row.get("id"));
        view.put("status", row.get("status"));
        view.put("plan_snapshot_id", row.get("plan_snapshot_id"));
        view.put("plan_id", row.get("plan_id"));
        view.put("code", row.get("code"));
        view.put("name", row.get("name"));
        view.put("billing_cycle", row.get("billing_cycle"));
        view.put("price", row.get("price"));
        view.put("currency", row.get("currency"));
        view.put("credits_included", row.get("credits_included"));
        view.put("bonus_credits", row.get("bonus_credits"));
        view.put("validity_days", row.get("validity_days"));
        view.put("seat_count", row.get("seat_count"));
        view.put("period_start", row.get("period_start"));
        view.put("period_end", row.get("period_end"));
        Object autoRenew = row.get("auto_renew");
        view.put("auto_renew", Boolean.TRUE.equals(autoRenew)
                || (autoRenew instanceof Number n && n.intValue() != 0));
        view.put("revision", row.get("revision"));
        return view;
    }

    /** PATCH /api/v1/me/subscription/auto-renew：开关即时落库＋审计前后值（active/past_due）。 */
    @PatchMapping("/api/v1/me/subscription/auto-renew")
    public Map<String, Object> autoRenew(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody tools.jackson.databind.JsonNode body) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
        boolean enabled = body.path("enabled").asBoolean(false);
        List<Map<String, Object>> previousRows = jdbc.queryForList(
                "SELECT s.auto_renew <> 0 AS renew_enabled, ps.audience, ps.billing_cycle"
                        + " FROM business_subscription s JOIN business_plan_snapshot ps ON ps.id ="
                        + " s.plan_snapshot_id WHERE s.owner_type = 'account' AND s.owner_id = ?"
                        + " AND s.status IN ('active','past_due')",
                me.accountId());
        if (previousRows.isEmpty()) {
            throw new ApiException(
                    ApiError.SUBSCRIPTION_NOT_FOUND, HttpStatus.NOT_FOUND, "账号无在期订阅");
        }
        Map<String, Object> current = previousRows.get(0);
        SubscriptionRenewalPolicy.requireRenewable(
                "account", String.valueOf(current.get("audience")),
                String.valueOf(current.get("billing_cycle")));
        boolean previous = Boolean.TRUE.equals(current.get("renew_enabled"));
        jdbc.update(
                "UPDATE business_subscription SET auto_renew = ? WHERE owner_type = 'account'"
                        + " AND owner_id = ? AND status IN ('active','past_due')",
                enabled ? 1 : 0,
                me.accountId());
        audit.append(
                "subscription.auto_renew",
                me.accountId(),
                null,
                Map.of("before", Map.of("auto_renew", previous),
                        "after", Map.of("auto_renew", enabled)));
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("auto_renew", enabled);
        return view;
    }

    /** POST /api/v1/me/subscription/cancel：退订＝权益保留至 period_end（无退款路径）。 */
    @PostMapping("/api/v1/me/subscription/cancel")
    public Map<String, Object> cancel(
            @RequestHeader(value = "Authorization", required = false) String authorization) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
        int updated = jdbc.update(
                "UPDATE business_subscription SET auto_renew = 0 WHERE owner_type = 'account'"
                        + " AND owner_id = ? AND status IN ('active','past_due')",
                me.accountId());
        if (updated == 0) {
            throw new ApiException(
                    ApiError.SUBSCRIPTION_NOT_FOUND, HttpStatus.NOT_FOUND, "账号无在期订阅");
        }
        audit.append(
                "subscription.cancel",
                me.accountId(),
                null,
                Map.of("effect", "权益保留至 period_end"));
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("status", "cancel_requested");
        view.put("note", "权益保留至当前周期结束，到期后停用（无退款路径）");
        return view;
    }
}
