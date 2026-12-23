package com.uwork.server.modelgateway.channel.dao;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

@Repository
public class ModelSyncRepository {
    private static final String COLUMNS = "model_id,upstream_model_id,name,description,provider,inference_provider,"
            + "capabilities_raw,capabilities_norm,thinking_levels,default_level,operator_overrides,embedding_dimensions,"
            + "context_window,max_input_tokens,max_output_tokens,"
            + "max_reasoning_tokens,reasoning_max_input_tokens,reasoning_max_output_tokens,request_modality,response_modality,"
            + "features,published_time,equivalent_snapshot,offline_info,prices_raw,synced_at";
    private static final List<String> FIELDS = Arrays.asList(COLUMNS.split(","));
    private static final Set<String> JSON_FIELDS = Set.of("capabilities_raw", "capabilities_norm", "thinking_levels",
            "operator_overrides",
            "request_modality", "response_modality", "features", "equivalent_snapshot", "offline_info", "prices_raw");
    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public ModelSyncRepository(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    private ObjectNode mapRow(java.sql.ResultSet rs, int row) throws java.sql.SQLException {
        ObjectNode result = mapper.createObjectNode();
        for (String field : FIELDS) {
            String text = rs.getString(field);
            if (text == null) result.putNull(field);
            else if (JSON_FIELDS.contains(field)) result.set(field, mapper.readTree(text));
            else if ("synced_at".equals(field)) result.put(field, rs.getTimestamp(field).toInstant().toString());
            else result.set(field, mapper.valueToTree(rs.getObject(field)));
        }
        return result;
    }

    public Optional<ObjectNode> find(String modelId) {
        return jdbc.query("SELECT " + COLUMNS + " FROM business_model_sync_snapshot WHERE model_id = ?",
                this::mapRow, modelId).stream().findFirst();
    }

    /** 当前读并锁定快照行：调用方须已持有所在渠道行锁（锁顺序：渠道 → 差异 → 快照）。 */
    public Optional<ObjectNode> findForUpdate(String modelId) {
        return jdbc.query("SELECT " + COLUMNS + " FROM business_model_sync_snapshot WHERE model_id = ? FOR UPDATE",
                this::mapRow, modelId).stream().findFirst();
    }

    /** 列表接口一次取全部快照，避免逐模型查询。 */
    public java.util.Map<String, ObjectNode> findAll() {
        java.util.Map<String, ObjectNode> result = new java.util.HashMap<>();
        jdbc.query("SELECT " + COLUMNS + " FROM business_model_sync_snapshot", this::mapRow)
                .forEach(node -> result.put(node.path("model_id").asText(), node));
        return result;
    }

    private static Object parameter(String field, JsonNode value) {
        if (value.isNull() || value.isMissingNode()) return null;
        if (JSON_FIELDS.contains(field)) return value.toString();
        if ("synced_at".equals(field)) return Timestamp.from(Instant.parse(value.asText()));
        if (value.isNumber()) return value.asLong();
        return value.asText();
    }

    public void save(ObjectNode snapshot) {
        List<Object> values = new ArrayList<>();
        for (String field : FIELDS) {
            values.add(parameter(field, snapshot.path(field)));
        }
        String assignments = String.join(",", FIELDS.stream().filter(f -> !"model_id".equals(f))
                .map(f -> f + " = VALUES(" + f + ")").toList());
        jdbc.update("INSERT INTO business_model_sync_snapshot (" + COLUMNS + ") VALUES ("
                + String.join(",", java.util.Collections.nCopies(FIELDS.size(), "?"))
                + ") ON DUPLICATE KEY UPDATE " + assignments, values.toArray());
    }

    public void createDiff(String id, String modelId, JsonNode candidate, JsonNode items, String actor) {
        jdbc.update("UPDATE business_model_sync_diff SET status='discarded',decided_by=?,decided_at=CURRENT_TIMESTAMP(6)"
                + " WHERE model_id=? AND status='pending'", actor, modelId);
        jdbc.update("INSERT INTO business_model_sync_diff (id,model_id,candidate_snapshot,diff_json,created_by)"
                + " VALUES (?,?,?,?,?)", id, modelId, candidate.toString(), items.toString(), actor);
    }

    /**
     * 只更新确认的上游列、上游模型 ID 与同步时间，不写 operator_overrides 等其他列：
     * 运营在确认之前提交的维护值必须保留。行须已由 {@link #findForUpdate} 锁定。
     */
    public void applyUpstream(String modelId, List<String> columns, ObjectNode values) {
        List<String> assigned = new ArrayList<>(columns);
        assigned.add("upstream_model_id");
        assigned.add("synced_at");
        List<Object> parameters = new ArrayList<>();
        for (String column : assigned) {
            if (!FIELDS.contains(column) || "model_id".equals(column) || "operator_overrides".equals(column)) {
                throw new IllegalArgumentException("快照列不可由同步确认写入：" + column);
            }
            parameters.add(parameter(column, values.path(column)));
        }
        parameters.add(modelId);
        jdbc.update("UPDATE business_model_sync_snapshot SET "
                + String.join(",", assigned.stream().map(c -> c + " = ?").toList())
                + " WHERE model_id = ?", parameters.toArray());
    }

    public Optional<ObjectNode> diff(String id) {
        return queryDiff("SELECT id,model_id,status,candidate_snapshot,diff_json FROM business_model_sync_diff WHERE id=?", id);
    }

    /** 当前读并锁定差异行：可重复读下普通读会沿用事务内首次读取的旧视图，看不到并发确认的结果。 */
    public Optional<ObjectNode> diffForUpdate(String id) {
        return queryDiff("SELECT id,model_id,status,candidate_snapshot,diff_json FROM business_model_sync_diff"
                + " WHERE id=? FOR UPDATE", id);
    }

    private Optional<ObjectNode> queryDiff(String sql, String id) {
        return jdbc.query(sql, (rs, row) -> {
            ObjectNode result = mapper.createObjectNode();
            result.put("id", rs.getString(1));
            result.put("model_id", rs.getString(2));
            result.put("status", rs.getString(3));
            result.set("candidate_snapshot", mapper.readTree(rs.getString(4)));
            result.set("items", mapper.readTree(rs.getString(5)));
            return result;
        }, id).stream().findFirst();
    }

    /** 只结束仍待确认的差异；返回 false 表示已被处理（重复或并发确认），调用方必须拒绝并回滚。 */
    public boolean decide(String id, boolean applied, String actor) {
        return jdbc.update("UPDATE business_model_sync_diff SET status=?,decided_by=?,decided_at=CURRENT_TIMESTAMP(6)"
                + " WHERE id=? AND status='pending'", applied ? "applied" : "discarded", actor, id) == 1;
    }

    public void remove(String modelId) {
        jdbc.update("DELETE FROM business_model_sync_diff WHERE model_id=?", modelId);
        jdbc.update("DELETE FROM business_model_sync_snapshot WHERE model_id=?", modelId);
    }
}
