package com.uwork.server.commerce.billing.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionPrincipal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 结算轮只读分页读面（§5.14.1/§5.14.2；US-CLI-204）。
 *
 * <p>金额真源直接取 batch.settled_credits/platform_covered_credits，类型只取
 * batch.round_kind；模型与精度按本页 reply_ids 一次批量关联 usage 去重并复用
 * RoundService.precisionSummary 的同一规则，不逐行 SQL/N+1、不对累计 usage 重算金额。
 */
@Service
public class BillingRoundsReadService {

    private static final Set<Integer> SIZES = Set.of(5, 10, 20, 50, 100);
    private static final Set<String> KINDS = Set.of("chat", "auxiliary");

    private final JdbcTemplate jdbc;

    public BillingRoundsReadService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Map<String, Object> list(
            SessionPrincipal principal,
            int page,
            int size,
            String from,
            String to,
            String modelId,
            String kind) {
        if (page < 0) {
            throw badRequest("page 须为非负整数");
        }
        if (!SIZES.contains(size)) {
            throw badRequest("size 仅支持 5/10/20/50/100");
        }
        Instant fromAt = parseInstant(from, "from");
        Instant toAt = parseInstant(to, "to");
        if (fromAt != null && toAt != null && !fromAt.isBefore(toAt)) {
            throw badRequest("from 须早于 to");
        }
        String safeKind = kind == null || kind.isBlank() ? null : kind.trim();
        if (safeKind != null && !KINDS.contains(safeKind)) {
            throw badRequest("kind 仅支持 chat/auxiliary");
        }
        String safeModel = modelId == null || modelId.isBlank() ? null : modelId.trim();

        StringBuilder where = new StringBuilder(
                " WHERE b.owner_type = 'account' AND b.owner_id = ?");
        List<Object> params = new ArrayList<>();
        params.add(principal.accountId());
        if (fromAt != null) {
            where.append(" AND COALESCE(b.settled_at, b.opened_at) >= ?");
            params.add(Timestamp.from(fromAt));
        }
        if (toAt != null) {
            where.append(" AND COALESCE(b.settled_at, b.opened_at) < ?");
            params.add(Timestamp.from(toAt));
        }
        if (safeKind != null) {
            where.append(" AND b.round_kind = ?");
            params.add(safeKind);
        }
        if (safeModel != null) {
            where.append(" AND EXISTS (SELECT 1 FROM business_usage_record u"
                    + " WHERE u.reply_id = b.reply_id AND u.model_id = ?)");
            params.add(safeModel);
        }

        Long total = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch b" + where,
                Long.class,
                params.toArray());
        List<Object> pageParams = new ArrayList<>(params);
        pageParams.add(size);
        pageParams.add(page * size);
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT b.reply_id, b.session_id, b.round_kind, b.status, b.execution_state,"
                        + " b.opened_at, b.settled_at, b.finished_reason, b.stop_reason,"
                        + " b.settled_credits, b.platform_covered_credits,"
                        + " COALESCE(b.settled_at, b.opened_at) AS occurred_at"
                        + " FROM business_settle_batch b" + where
                        + " ORDER BY occurred_at DESC, b.reply_id DESC LIMIT ? OFFSET ?",
                pageParams.toArray());

        Map<String, UsageSummary> usage = loadUsage(rows.stream()
                .map(row -> String.valueOf(row.get("reply_id")))
                .toList());
        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> row : rows) {
            String replyId = String.valueOf(row.get("reply_id"));
            UsageSummary summary = usage.getOrDefault(replyId, UsageSummary.EMPTY);
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("reply_id", replyId);
            item.put("session_id", row.get("session_id"));
            item.put("round_kind", row.get("round_kind"));
            item.put("status", row.get("status"));
            item.put("execution_state", row.get("execution_state"));
            item.put("occurred_at", row.get("occurred_at"));
            item.put("opened_at", row.get("opened_at"));
            item.put("settled_at", row.get("settled_at"));
            item.put("finished_reason", row.get("finished_reason"));
            item.put("stop_reason", row.get("stop_reason"));
            item.put("settled_credits", row.get("settled_credits"));
            item.put("platform_covered_credits", row.get("platform_covered_credits"));
            item.put("models", new ArrayList<>(summary.models()));
            item.put("precision_summary", precisionSummary(summary.precisions()));
            items.add(item);
        }
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("page", page);
        view.put("size", size);
        view.put("total", total == null ? 0 : total);
        view.put("items", items);
        return view;
    }

    private Map<String, UsageSummary> loadUsage(List<String> replyIds) {
        Map<String, UsageSummary> result = new LinkedHashMap<>();
        if (replyIds.isEmpty()) {
            return result;
        }
        String placeholders = String.join(",", replyIds.stream().map(id -> "?").toList());
        jdbc.query(
                "SELECT reply_id, model_id, `precision` FROM business_usage_record"
                        + " WHERE reply_id IN (" + placeholders + ")"
                        + " ORDER BY reply_id, model_id",
                rs -> {
                    String replyId = rs.getString(1);
                    UsageSummary summary = result.computeIfAbsent(replyId, key -> new UsageSummary());
                    summary.models().add(rs.getString(2));
                    summary.precisions().add(rs.getString(3));
                },
                replyIds.toArray());
        return result;
    }

    /** 与 RoundService.precisionSummary 同一规则（无明细/仅 unknown→unknown；混合→mixed）。 */
    static String precisionSummary(Set<String> precisions) {
        if (precisions.isEmpty()) {
            return "unknown";
        }
        boolean measured = precisions.contains("measured");
        boolean estimated = precisions.contains("estimated");
        boolean unknown = precisions.contains("unknown");
        if (!measured && !estimated) {
            return "unknown";
        }
        if (unknown || (measured && estimated)) {
            return "mixed";
        }
        return measured ? "final" : "estimated";
    }

    private static Instant parseInstant(String raw, String field) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return OffsetDateTime.parse(raw.trim()).toInstant();
        } catch (DateTimeParseException e) {
            throw badRequest(field + " 须为带时区的 ISO-8601 时间");
        }
    }

    private static ApiException badRequest(String detail) {
        return new ApiException(
                ApiError.BILLING_ROUND_INVALID, HttpStatus.BAD_REQUEST, detail);
    }

    private record UsageSummary(Set<String> models, Set<String> precisions) {
        static final UsageSummary EMPTY = new UsageSummary(
                new LinkedHashSet<>(), new LinkedHashSet<>());

        UsageSummary() {
            this(new LinkedHashSet<>(), new LinkedHashSet<>());
        }
    }
}
