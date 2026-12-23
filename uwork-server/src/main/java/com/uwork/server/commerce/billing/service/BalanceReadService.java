package com.uwork.server.commerce.billing.service;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 余额读面（§5.14.1）：扩展现有 GET /api/v1/me/balance 同一快照。
 *
 * <p>有效批次＝active 且未过期（含剩余为 0 的已耗尽批次；作废/过期排除），
 * balance 仍为有效 remaining 之和；按来源分组只读派生，不新增余额真源。
 */
@Service
public class BalanceReadService {

    private final JdbcTemplate jdbc;

    public BalanceReadService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Map<String, Object> read(String accountId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, source, amount, remaining, expires_at, plan_snapshot_id"
                        + " FROM business_credit_lot"
                        + " WHERE owner_type = 'account' AND owner_id = ? AND status = 'active'"
                        + " AND (expires_at IS NULL OR expires_at > NOW(6))"
                        + " ORDER BY expires_at IS NULL, expires_at, created_at, id",
                accountId);
        BigDecimal balance = BigDecimal.ZERO;
        List<Map<String, Object>> lots = new ArrayList<>();
        Map<String, Map<String, Object>> groups = new LinkedHashMap<>();
        for (Map<String, Object> row : rows) {
            String source = String.valueOf(row.get("source"));
            Object planSnapshotId = row.get("plan_snapshot_id");
            String group = sourceGroup(source, planSnapshotId);
            BigDecimal amount = (BigDecimal) row.get("amount");
            BigDecimal remaining = (BigDecimal) row.get("remaining");
            balance = balance.add(remaining);

            Map<String, Object> item = new LinkedHashMap<>();
            item.put("lot_id", row.get("id"));
            item.put("source", source);
            item.put("amount", amount);
            item.put("remaining", remaining);
            item.put("expires_at", row.get("expires_at"));
            item.put("plan_snapshot_id", planSnapshotId);
            item.put("source_group", group);
            item.put("exhausted", remaining.signum() == 0);
            lots.add(item);

            Map<String, Object> bucket = groups.computeIfAbsent(group, key -> {
                Map<String, Object> created = new LinkedHashMap<>();
                created.put("source_group", key);
                created.put("amount", BigDecimal.ZERO);
                created.put("remaining", BigDecimal.ZERO);
                created.put("lot_count", 0);
                return created;
            });
            bucket.put("amount", ((BigDecimal) bucket.get("amount")).add(amount));
            bucket.put("remaining", ((BigDecimal) bucket.get("remaining")).add(remaining));
            bucket.put("lot_count", ((Number) bucket.get("lot_count")).intValue() + 1);
        }
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("account_id", accountId);
        view.put("balance", balance);
        view.put("lots", lots);
        view.put("source_groups", new ArrayList<>(groups.values()));
        return view;
    }

    /** 来源分组：有快照的 purchase=套餐基础、有快照的 bonus=套餐赠送、trial=体验，其余=其他。 */
    static String sourceGroup(String source, Object planSnapshotId) {
        boolean hasPlan = planSnapshotId != null && !String.valueOf(planSnapshotId).isBlank();
        if (hasPlan && "purchase".equals(source)) {
            return "plan_purchase";
        }
        if (hasPlan && "bonus".equals(source)) {
            return "plan_bonus";
        }
        if ("trial".equals(source)) {
            return "trial";
        }
        return "other";
    }
}
