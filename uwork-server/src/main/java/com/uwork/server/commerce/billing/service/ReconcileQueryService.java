package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.billing.dao.ReconcileRunRepository;
import com.uwork.server.common.ApiException;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 对账查询（US-PLT-16 运营半边；§5.5.3 Q-1 登记；T09）：三口径 GET 只读已保存任务结果
 * （system_reconcile_run，运行由调度/直调触发，查询无写副作用）；roundDetail 经真实调用关联键
 * （reply_id → request_id/retry_seq → usage/ledger）串联，不再按「个人账号＋一小时时间窗」猜归属。
 * 字段白名单元数据级（不含提示词/会话/文件正文与人设）。
 */
@Service
public class ReconcileQueryService {

    private static final DateTimeFormatter HOUR_KEY = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH");

    private final JdbcTemplate jdbc;
    private final ReconcileRunRepository runs;

    public ReconcileQueryService(JdbcTemplate jdbc, ReconcileRunRepository runs) {
        this.jdbc = jdbc;
        this.runs = runs;
    }

    /** 每日恒等口径：已保存任务结果（period_key=UTC 日；区间缺省全库）。 */
    public Map<String, Object> daily(String from, String to) {
        return savedRuns("daily",
                from == null || from.isBlank() ? "0000-01-01" : from,
                to == null || to.isBlank() ? "9999-12-31" : to,
                "每日恒等式：Σ流水＝Σ批次剩余＝余额（两侧独立计算）；平台承担单列不混入消费");
    }

    /** 每小时差异口径：已保存任务结果（period_key=UTC 小时）。 */
    public Map<String, Object> hourly() {
        return savedRuns("hourly", "0000-01-01T00", "9999-12-31T23",
                "每小时 usage 对账：差异 >0.5% 告警并暂停主体新消费（不冻结余额，保留计量供复核）");
    }

    /** 未配对口径：已保存任务结果的差异引用汇总（超期未配对必进告警；正常在途不误报）。 */
    public Map<String, Object> unpaired(String from, String to) {
        String fromKey = from == null || from.isBlank()
                ? "0000-01-01T00"
                : HOUR_KEY.format(Instant.parse(from).atZone(ZoneOffset.UTC));
        String toKey = to == null || to.isBlank()
                ? "9999-12-31T23"
                : HOUR_KEY.format(Instant.parse(to).atZone(ZoneOffset.UTC));
        List<Map<String, Object>> runsRows = runs.listRows("unpaired", fromKey, toKey, 50);
        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> run : runsRows) {
            items.addAll(itemsOf(String.valueOf(run.get("result_meta"))));
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("healthy", items.isEmpty());
        result.put("total", items.size());
        result.put("items", items);
        result.put("has_results", !runsRows.isEmpty());
        result.put("note", "不配对调用仅告警不收费（USAGE_UNPAIRED）；超期未配对必进告警，正常在途不误报");
        return result;
    }

    /** reply_id 三源明细：网关调用记录 × usage × 账本流水按真实关联键串联（REQ-QUALITY-06；元数据级）。 */
    /**
     * 每月口径报表（计划 T11；§5.5.3 2026-11-22 Q-1/Q-5 登记）：月份=UTC 自然月；订单收入按
     * fulfillment_at 月归集（代开无订单行不入收入）；四列分列＝月度订单收入/用户实扣/上游成本/
     * 平台承担尾差；与账本/调用明细同源恒等；只读、元数据级无正文（REQ-QUALITY-04）。
     */
    public Map<String, Object> monthly(String month) {
        if (month == null || !month.matches("^\\d{4}-(0[1-9]|1[0-2])$")) {
            throw new ApiException(
                    null, org.springframework.http.HttpStatus.BAD_REQUEST,
                    "month 须为 UTC 月格式 YYYY-MM");
        }
        String rangeStart = month + "-01 00:00:00";
        String rangeEnd = "DATE_ADD('" + rangeStart + "', INTERVAL 1 MONTH)";
        // 订单收入：已履约订单（fulfillment_at 落在本月；payment_conflict/closed 不计）
        java.math.BigDecimal orderRevenue = jdbc.queryForObject(
                "SELECT COALESCE(SUM(amount), 0) FROM business_order WHERE fulfillment_at >= '"
                        + rangeStart + "' AND fulfillment_at < " + rangeEnd
                        + " AND status = 'paid'",
                java.math.BigDecimal.class);
        // 用户实扣／平台承担尾差：usage 明细同源（charged/platform_covered 按入账月）
        Map<String, Object> usage = jdbc.queryForMap(
                "SELECT COALESCE(SUM(charged_credits), 0) AS charged, COALESCE(SUM("
                        + "platform_covered_credits), 0) AS platform FROM business_usage_record"
                        + " WHERE created_at >= '" + rangeStart + "' AND created_at < " + rangeEnd);
        // 上游成本（原币；仅 deepseek USD 一档时标 currency；多币种分列）
        var upstream = jdbc.queryForList(
                "SELECT upstream_currency AS currency, COALESCE(SUM(upstream_cost), 0) AS cost FROM"
                        + " business_gateway_call_record WHERE accounted_at >= '" + rangeStart
                        + "' AND accounted_at < " + rangeEnd + " AND upstream_cost IS NOT NULL"
                        + " GROUP BY upstream_currency");
        // 过渡代开（不入收入，审计可查）：本月 transition_grant 流水计数
        Integer transitionGrants = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE entry_type = 'grant'"
                        + " AND ref_type = 'transition_grant' AND created_at >= '" + rangeStart
                        + "' AND created_at < " + rangeEnd,
                Integer.class);
        Map<String, Object> result = new java.util.LinkedHashMap<>();
        result.put("month", month);
        result.put("order_revenue", orderRevenue);
        result.put("user_charged_credits", usage.get("charged"));
        result.put("platform_covered_credits", usage.get("platform"));
        result.put("upstream_cost", upstream);
        result.put("transition_grants_excluded_from_revenue", transitionGrants);
        return result;
    }

    public Map<String, Object> roundDetail(String replyId) {
        List<Map<String, Object>> calls = jdbc.queryForList(
                "SELECT request_id, retry_seq, model_id, status, usage_precision, is_billable,"
                        + " input_tokens, output_tokens, upstream_cost, upstream_currency, created_at"
                        + " FROM business_gateway_call_record WHERE reply_id = ?"
                        + " ORDER BY created_at, request_id",
                replyId);
        // T09：流水按真实关联键（consume 流水 ref_id＝request_id）串联，不用时间窗猜归属
        List<Map<String, Object>> entries = jdbc.queryForList(
                "SELECT entry_type, lot_id, delta, balance_after, ref_type, ref_id, rate_version,"
                        + " created_at FROM business_credit_ledger_entry e"
                        + " WHERE e.ref_type = 'usage' AND e.ref_id IN"
                        + " (SELECT request_id FROM business_gateway_call_record WHERE reply_id = ?)"
                        + " ORDER BY e.created_at, e.id",
                replyId);
        Map<String, Object> batch = jdbc.queryForList(
                        "SELECT reply_id, account_id, owner_type, owner_id, status, rate_version,"
                                + " accrued_credits, settled_credits, platform_covered_credits, usage_digest"
                                + " FROM business_settle_batch WHERE reply_id = ?", replyId)
                .stream().findFirst().orElse(null);
        List<Map<String, Object>> usage = jdbc.queryForList(
                "SELECT u.request_id, u.retry_seq, u.input_tokens, u.output_tokens, u.raw_credits,"
                        + " u.charged_credits, u.platform_covered_credits, u.is_billable,"
                        + " c.usage_revision"
                        + " FROM business_usage_record u JOIN business_gateway_call_record c"
                        + " ON u.request_id = c.request_id AND u.retry_seq = c.retry_seq"
                        + " WHERE c.reply_id = ?",
                replyId);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("reply_id", replyId);
        result.put("batch", batch);
        result.put("gateway_calls", calls);
        result.put("usage_records", usage);
        result.put("ledger_entries", entries);
        return result;
    }

    private Map<String, Object> savedRuns(String jobKind, String fromKey, String toKey, String note) {
        List<Map<String, Object>> rows = runs.listRows(jobKind, fromKey, toKey, 50);
        boolean healthy = true;
        boolean hasResults = !rows.isEmpty();
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> row : rows) {
            Map<String, Object> item = new LinkedHashMap<>();
            String status = String.valueOf(row.get("status"));
            item.put("period_key", row.get("period_key"));
            item.put("status", status);
            item.put("started_at", row.get("started_at"));
            item.put("finished_at", row.get("finished_at"));
            List<String> findings = findingsOf(String.valueOf(row.get("result_meta")),
                    "daily".equals(jobKind) ? "violations" : "alerts");
            item.put("findings", findings);
            item.put("healthy", "succeeded".equals(status) && findings.isEmpty());
            if (!Boolean.TRUE.equals(item.get("healthy"))) {
                healthy = false;
            }
            out.add(item);
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("healthy", healthy);
        result.put("has_results", hasResults);
        result.put("runs", out);
        result.put("note", note);
        return result;
    }

    private List<String> findingsOf(String metaJson, String key) {
        try {
            var root = new tools.jackson.databind.ObjectMapper()
                    .readTree(metaJson == null ? "{}" : metaJson);
            var array = root.path(key);
            List<String> out = new ArrayList<>();
            if (array.isArray()) {
                for (var item : array) {
                    out.add(item.asString());
                }
            }
            return out;
        } catch (Exception e) {
            return List.of();
        }
    }

    private List<Map<String, Object>> itemsOf(String metaJson) {
        try {
            var root = new tools.jackson.databind.ObjectMapper()
                    .readTree(metaJson == null ? "{}" : metaJson);
            var array = root.path("items");
            List<Map<String, Object>> out = new ArrayList<>();
            if (array.isArray()) {
                for (var item : array) {
                    Map<String, Object> map = new LinkedHashMap<>();
                    for (String field : List.of("request_id", "retry_seq", "reply_id", "owner_type",
                            "owner_id", "model_id", "created_at")) {
                        map.put(field, item.path(field).asString(null));
                    }
                    out.add(map);
                }
            }
            return out;
        } catch (Exception e) {
            return List.of();
        }
    }
}
