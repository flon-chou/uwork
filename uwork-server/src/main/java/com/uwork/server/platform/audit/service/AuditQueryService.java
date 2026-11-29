package com.uwork.server.platform.audit.service;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 审计查询（US-PLT-01 GWT④）：按时间/操作人/对象筛选，只读元数据列白名单
 * （REQ-QUALITY-04 元数据级上限——响应不含提示词、会话与文件正文字段）。
 */
@Service
public class AuditQueryService {

    /** 响应白名单列（IT 断言面）：任何正文类字段不得加入。 */
    public static final List<String> ALLOWED_COLUMNS =
            List.of(
                    "id", "occurred_at", "actor_type", "actor_id", "action", "subject_type",
                    "subject_id", "outcome", "source_device", "batch_id", "chain_index", "metadata");

    private static final String SELECT =
            "SELECT id, occurred_at, actor_type, actor_id, action, subject_type, subject_id,"
                    + " outcome, source_device, batch_id, chain_index, metadata"
                    + " FROM system_audit_event";

    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public AuditQueryService(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    public Map<String, Object> query(
            String from,
            String to,
            String actorId,
            String subjectType,
            String subjectId,
            String action,
            int page,
            int size) {
        StringBuilder where = new StringBuilder(" WHERE 1=1");
        List<Object> args = new ArrayList<>();
        if (from != null && !from.isBlank()) {
            where.append(" AND occurred_at >= ?");
            args.add(Timestamp.from(Instant.parse(from)));
        }
        if (to != null && !to.isBlank()) {
            where.append(" AND occurred_at <= ?");
            args.add(Timestamp.from(Instant.parse(to)));
        }
        if (actorId != null && !actorId.isBlank()) {
            where.append(" AND actor_id = ?");
            args.add(actorId);
        }
        if (subjectType != null && !subjectType.isBlank()) {
            where.append(" AND subject_type = ?");
            args.add(subjectType);
        }
        if (subjectId != null && !subjectId.isBlank()) {
            where.append(" AND subject_id = ?");
            args.add(subjectId);
        }
        if (action != null && !action.isBlank()) {
            where.append(" AND action = ?");
            args.add(action);
        }
        Integer total =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event" + where, Integer.class, args.toArray());
        List<Object> pageArgs = new ArrayList<>(args);
        pageArgs.add(size);
        pageArgs.add(Math.max(0, page) * size);
        List<Map<String, Object>> items =
                jdbc.query(
                        SELECT + where + " ORDER BY occurred_at DESC, id LIMIT ? OFFSET ?",
                        (rs, i) -> {
                            Map<String, Object> row = new LinkedHashMap<>();
                            row.put("id", rs.getString("id"));
                            row.put("occurred_at", rs.getTimestamp("occurred_at").toInstant());
                            row.put("actor_type", rs.getString("actor_type"));
                            row.put("actor_id", rs.getString("actor_id"));
                            row.put("action", rs.getString("action"));
                            row.put("subject_type", rs.getString("subject_type"));
                            row.put("subject_id", rs.getString("subject_id"));
                            row.put("outcome", rs.getString("outcome"));
                            row.put("source_device", rs.getString("source_device"));
                            row.put("batch_id", rs.getString("batch_id"));
                            int chainIndex = rs.getInt("chain_index");
                            row.put("chain_index", rs.wasNull() ? null : chainIndex);
                            String metadataJson = rs.getString("metadata");
                            row.put("metadata", readTree(metadataJson));
                            return row;
                        },
                        pageArgs.toArray());
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("items", items);
        result.put("page", page);
        result.put("size", size);
        result.put("total", total == null ? 0 : total);
        return result;
    }

    private JsonNode readTree(String json) {
        try {
            return mapper.readTree(json);
        } catch (Exception e) {
            return mapper.createObjectNode();
        }
    }
}
