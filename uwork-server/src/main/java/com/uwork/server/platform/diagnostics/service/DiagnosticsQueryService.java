package com.uwork.server.platform.diagnostics.service;

import com.uwork.server.platform.diagnostics.controller.DiagnosticsIngestionController;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 模型参数不生效率聚合查询（US-PLT-17；§9.5 管理面数据源）：按模型聚合事件率
 * （param_ineffective/总事件）＋空正文两错误码（EMPTY_ASSISTANT_OUTPUT/UPSTREAM_EMPTY）
 * 占比＋完成原因分型统计（timeout/interrupted/complete——只分型计数，不断言错因）；
 * 支持时间（from/to）与模型渠道过滤。只读、元数据级：仅计数聚合，不回传 detail/正文
 * （REQ-QUALITY-04）。
 */
@Service
public class DiagnosticsQueryService {

    /** §9.5 防线事件类型枚举。 */
    public static final java.util.Set<String> EVENT_TYPES =
            java.util.Set.of("param_ineffective", "empty_output", "thinking_risk");

    /** 完成原因分型（超时/中断/完成；不断言错因）。 */
    public static final java.util.Set<String> FINISH_REASONS =
            java.util.Set.of("timeout", "interrupted", "complete");

    /** 空正文两错误码（§9.5 防线三）。 */
    public static final java.util.Set<String> EMPTY_OUTPUT_CODES =
            java.util.Set.of("EMPTY_ASSISTANT_OUTPUT", "UPSTREAM_EMPTY");


    private final JdbcTemplate jdbc;

    public DiagnosticsQueryService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** GET /api/v1/admin/model-ineffectiveness 聚合视图。 */
    public Map<String, Object> aggregate(String from, String to, String modelId, String channelId) {
        StringBuilder where = new StringBuilder(" WHERE 1=1");
        List<Object> args = new ArrayList<>();
        if (from != null && !from.isBlank()) {
            where.append(" AND occurred_at >= ?");
            args.add(Timestamp.from(Instant.parse(from)));
        }
        if (to != null && !to.isBlank()) {
            where.append(" AND occurred_at < ?");
            args.add(Timestamp.from(Instant.parse(to)));
        }
        if (modelId != null && !modelId.isBlank()) {
            where.append(" AND model_id = ?");
            args.add(modelId);
        }
        if (channelId != null && !channelId.isBlank()) {
            where.append(" AND channel_id = ?");
            args.add(channelId);
        }
        // 事件类型×完成原因分型计数（一条 GROUP BY 拉齐，Java 侧组装——分型只计数不断言错因）
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT model_id, event_type, finish_reason, COUNT(*) AS cnt"
                        + " FROM business_diagnostic_event" + where
                        + " GROUP BY model_id, event_type, finish_reason",
                args.toArray());
        Map<String, ModelAgg> byModel = new LinkedHashMap<>();
        for (Map<String, Object> row : rows) {
            String model = String.valueOf(row.get("model_id"));
            long count = ((Number) row.get("cnt")).longValue();
            ModelAgg agg = byModel.computeIfAbsent(model, ModelAgg::new);
            agg.add(String.valueOf(row.get("event_type")),
                    String.valueOf(row.get("finish_reason")), count);
        }
        // 空正文两码明细（detail_json.error_code；仅 empty_output 事件携带）
        List<Object> codeArgs = new ArrayList<>(args);
        codeArgs.add("empty_output");
        List<Map<String, Object>> codeRows = jdbc.queryForList(
                "SELECT model_id, JSON_UNQUOTE(JSON_EXTRACT(detail_json, '$.error_code')) AS"
                        + " code, COUNT(*) AS cnt FROM business_diagnostic_event" + where
                        + " AND event_type = ? GROUP BY model_id, code",
                codeArgs.toArray());
        for (Map<String, Object> row : codeRows) {
            ModelAgg agg = byModel.get(String.valueOf(row.get("model_id")));
            if (agg != null) {
                agg.addEmptyCode(String.valueOf(row.get("code")),
                        ((Number) row.get("cnt")).longValue());
            }
        }
        List<Map<String, Object>> models = new ArrayList<>();
        for (ModelAgg agg : byModel.values()) {
            models.add(agg.view());
        }
        models.sort((a, b) -> Long.compare(
                ((Number) b.get("total_events")).longValue(),
                ((Number) a.get("total_events")).longValue()));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("from", from);
        result.put("to", to);
        result.put("model_id", modelId);
        result.put("channel_id", channelId);
        result.put("models", models);
        return result;
    }

    /** 单模型聚合中间态（事件类型/分型/两码计数）。 */
    private static final class ModelAgg {
        private final String modelId;
        private long total;
        private final Map<String, Long> byEventType = new LinkedHashMap<>();
        private final Map<String, Long> byFinishReason = new LinkedHashMap<>();
        private final Map<String, Long> emptyCodes = new LinkedHashMap<>();

        ModelAgg(String modelId) {
            this.modelId = modelId;
        }

        void add(String eventType, String finishReason, long count) {
            total += count;
            byEventType.merge(eventType, count, Long::sum);
            byFinishReason.merge(finishReason, count, Long::sum);
        }

        void addEmptyCode(String code, long count) {
            emptyCodes.merge(code, count, Long::sum);
        }

        Map<String, Object> view() {
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("model_id", modelId);
            view.put("total_events", total);
            Map<String, Object> types = new LinkedHashMap<>();
            for (String type : EVENT_TYPES) {
                types.put(type, byEventType.getOrDefault(type, 0L));
            }
            view.put("by_event_type", types);
            view.put("param_ineffective_rate", rate(
                    byEventType.getOrDefault("param_ineffective", 0L), total));
            long emptyTotal = byEventType.getOrDefault("empty_output", 0L);
            Map<String, Object> codes = new LinkedHashMap<>();
            for (String code : EMPTY_OUTPUT_CODES) {
                long count = emptyCodes.getOrDefault(code, 0L);
                Map<String, Object> entry = new LinkedHashMap<>();
                entry.put("count", count);
                entry.put("share", rate(count, emptyTotal));
                codes.put(code, entry);
            }
            view.put("empty_output_codes", codes);
            Map<String, Object> finish = new LinkedHashMap<>();
            for (String reason : FINISH_REASONS) {
                finish.put(reason, byFinishReason.getOrDefault(reason, 0L));
            }
            view.put("by_finish_reason", finish);
            return view;
        }

        private static BigDecimal rate(long part, long total) {
            if (total <= 0) {
                return BigDecimal.ZERO.setScale(4, RoundingMode.HALF_UP);
            }
            return BigDecimal.valueOf(part)
                    .divide(BigDecimal.valueOf(total), 4, RoundingMode.HALF_UP);
        }
    }
}
