package com.uwork.server.commerce.billing.controller;

import com.uwork.server.commerce.billing.service.LedgerService;
import com.uwork.server.commerce.billing.service.SubscriptionRenewalPolicy;
import com.uwork.server.identity.organization.service.OrganizationService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.platform.audit.service.AuditService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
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

    public MeBillingController(SessionResolver sessionAuth, JdbcTemplate jdbc, AuditService audit) {
        this.sessionAuth = sessionAuth;
        this.jdbc = jdbc;
        this.audit = audit;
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

    @GetMapping("/api/v1/me/ledger")
    public Map<String, Object> ledger(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestParam(value = "page", defaultValue = "0") int page,
            @RequestParam(value = "size", defaultValue = "20") int size) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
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
