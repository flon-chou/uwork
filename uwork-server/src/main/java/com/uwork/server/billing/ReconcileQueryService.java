package com.uwork.server.billing;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 对账查询（US-PLT-16 运营半边；§5.5.3 Q-1 登记）：三口径查询（每日恒等/每小时差异/未配对清单）
 * 与 reply_id 三源明细（网关调用记录×账本流水×调用明细——REQ-QUALITY-06）。字段白名单元数据级
 * （不含提示词/会话/文件正文与人设）。
 */
@Service
public class ReconcileQueryService {

    private final JdbcTemplate jdbc;
    private final ReconcileJob job;

    public ReconcileQueryService(JdbcTemplate jdbc, ReconcileJob job) {
        this.jdbc = jdbc;
        this.job = job;
    }

    /** 每日恒等口径：任务结果＋差异清单（直调任务；日期区间过滤违规行不适用——恒等式全库口径，返回任务结论）。 */
    public Map<String, Object> daily(String from, String to) {
        List<String> violations = job.dailyIdentity();
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("healthy", violations.isEmpty());
        result.put("violations", violations);
        result.put("checked_at", Timestamp.from(Instant.now()).toInstant());
        result.put("note", "每日恒等式：Σ流水＝Σ批次剩余＝余额（两侧独立计算）；平台承担单列不混入消费");
        return result;
    }

    /** 每小时差异口径：差异主体清单（含 frozen 主体）。 */
    public Map<String, Object> hourly() {
        List<String> alerts = job.hourlyUsage();
        List<Map<String, Object>> frozen = jdbc.queryForList(
                "SELECT owner_type, owner_id, status, version FROM business_billing_subject"
                        + " WHERE status = 'frozen' ORDER BY owner_type, owner_id");
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("healthy", alerts.isEmpty() && frozen.isEmpty());
        result.put("alerts", alerts);
        result.put("frozen_subjects", frozen);
        result.put("note", "每小时 usage 对账：差异 >0.5% 告警并暂停主体新消费（不冻结余额，保留计量供复核）");
        return result;
    }

    /** 未配对清单：网关已计费但无 usage_record 的调用（USAGE_UNPAIRED 告警语义，不据其收费）。 */
    public Map<String, Object> unpaired(String from, String to) {
        Instant fromAt = from == null || from.isBlank() ? Instant.EPOCH : Instant.parse(from);
        Instant toAt = to == null || to.isBlank() ? Instant.now() : Instant.parse(to);
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT c.request_id, c.retry_seq, c.reply_id, c.owner_type, c.owner_id,"
                        + " c.model_id, c.created_at FROM business_gateway_call_record c"
                        + " WHERE c.is_billable = 1 AND NOT EXISTS (SELECT 1 FROM business_usage_record u"
                        + " WHERE u.request_id = c.request_id AND u.retry_seq = c.retry_seq)"
                        + " AND c.created_at BETWEEN ? AND ? ORDER BY c.created_at DESC LIMIT 200",
                Timestamp.from(fromAt),
                Timestamp.from(toAt));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("items", rows);
        result.put("total", rows.size());
        result.put("note", "不配对调用仅告警不收费（USAGE_UNPAIRED）；补齐对账证据后人工核查");
        return result;
    }

    /** reply_id 三源明细：网关调用记录 × 账本流水 × 调用明细串联（REQ-QUALITY-06；元数据级）。 */
    public Map<String, Object> roundDetail(String replyId) {
        List<Map<String, Object>> calls = jdbc.queryForList(
                "SELECT request_id, retry_seq, model_id, status, usage_precision, is_billable,"
                        + " input_tokens, output_tokens, observed_credits, created_at"
                        + " FROM business_gateway_call_record WHERE reply_id = ?"
                        + " ORDER BY created_at, request_id",
                replyId);
        List<Map<String, Object>> entries = jdbc.queryForList(
                "SELECT entry_type, lot_id, delta, balance_after, ref_type, ref_id, rate_version,"
                        + " created_at FROM business_credit_ledger_entry e"
                        + " WHERE EXISTS (SELECT 1 FROM business_settle_batch b WHERE b.reply_id = ?"
                        + " AND e.owner_type = 'account' AND e.owner_id = b.account_id)"
                        + " AND e.created_at BETWEEN (SELECT MIN(created_at) FROM"
                        + " business_gateway_call_record WHERE reply_id = ?)"
                        + " AND DATE_ADD(COALESCE((SELECT MAX(created_at) FROM business_gateway_call_record"
                        + " WHERE reply_id = ?), NOW(6)), INTERVAL 1 HOUR) ORDER BY e.created_at, e.id",
                replyId, replyId, replyId);
        Map<String, Object> batch = jdbc.queryForList(
                        "SELECT reply_id, account_id, owner_type, owner_id, status, rate_version,"
                                + " accrued_credits, settled_credits, platform_covered_credits"
                                + " FROM business_settle_batch WHERE reply_id = ?", replyId)
                .stream().findFirst().orElse(null);
        List<Map<String, Object>> usage = jdbc.queryForList(
                "SELECT u.request_id, u.retry_seq, u.input_tokens, u.output_tokens, u.is_billable"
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
}
