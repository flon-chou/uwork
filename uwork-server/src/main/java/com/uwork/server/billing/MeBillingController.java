package com.uwork.server.billing;

import com.uwork.server.auth.SessionAuth;
import com.uwork.server.auth.dto.SessionPrincipal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 个人计费面端点（§5.9 2026-11-23 阶段 5 Q-1 裁定登记；计划 T-d01）：本人登录态只读。
 * GET /api/v1/me/balance＝余额＋有效批次摘要（US-CLI-43 余额卡数据源，主体解析与消费链同源
 * ——有效 lot＝active 且未过期）；GET /api/v1/me/ledger＝流水分页，行含精度标注 precision
 * （estimated 在途估算/final 最终实测，consume 行按关联 usage 记录映射）与类型区分
 * （grant/consume/expire/adjust；platform_covered 尾差自 settle 批次单列，不混入消费——
 * 平台承担不生成用户流水，§5.5.1）。两端点均只读、不产生账务变更。
 */
@RestController
public class MeBillingController {

    private final SessionAuth sessionAuth;
    private final JdbcTemplate jdbc;

    public MeBillingController(SessionAuth sessionAuth, JdbcTemplate jdbc) {
        this.sessionAuth = sessionAuth;
        this.jdbc = jdbc;
    }

    @GetMapping("/api/v1/me/balance")
    public Map<String, Object> balance(
            @RequestHeader(value = "Authorization", required = false) String authorization) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
        // 有效批次（与 LedgerService.lockEffective 同口径：active＋未过期＋剩余>0，FIFO 序）
        List<Map<String, Object>> lots = jdbc.queryForList(
                "SELECT id, source, remaining, expires_at FROM business_credit_lot"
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
}
