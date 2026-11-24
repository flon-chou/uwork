package com.uwork.server.gateway;

import java.sql.Timestamp;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/** business_model_channel 读写（DDL §2.7.1；api_key_cipher 信封密文永不回显）。 */
@Repository
public class ChannelRepository {

    public record ChannelRow(
            String id,
            String name,
            String provider,
            String baseUrl,
            byte[] apiKeyCipher,
            int priority,
            int weight,
            String retryPolicyJson,
            String paramMappingJson,
            String modelCatalogJson,
            String status,
            Timestamp updatedAt) {}

    private final JdbcTemplate jdbc;

    public ChannelRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private static final String COLUMNS =
            "id, name, provider, base_url, api_key_cipher, priority, weight, retry_policy,"
                    + " param_mapping, model_catalog, status, updated_at";

    private static final RowMapper<ChannelRow> ROW_MAPPER = (rs, i) ->
            new ChannelRow(
                    rs.getString(1),
                    rs.getString(2),
                    rs.getString(3),
                    rs.getString(4),
                    rs.getBytes(5),
                    rs.getInt(6),
                    rs.getInt(7),
                    rs.getString(8),
                    rs.getString(9),
                    rs.getString(10),
                    rs.getString(11),
                    rs.getTimestamp(12));

    public void insert(ChannelRow row) {
        jdbc.update(
                "INSERT INTO business_model_channel (id, name, provider, base_url, api_key_cipher,"
                        + " priority, weight, retry_policy, param_mapping, model_catalog, status)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row.id(),
                row.name(),
                row.provider(),
                row.baseUrl(),
                row.apiKeyCipher(),
                row.priority(),
                row.weight(),
                row.retryPolicyJson(),
                row.paramMappingJson(),
                row.modelCatalogJson(),
                row.status());
    }

    /** 局部更新：null 字段保持原值。 */
    public boolean patch(
            String id,
            String name,
            String provider,
            String baseUrl,
            byte[] apiKeyCipher,
            Integer priority,
            Integer weight,
            String retryPolicyJson,
            String paramMappingJson,
            String modelCatalogJson,
            String status) {
        StringBuilder sql = new StringBuilder("UPDATE business_model_channel SET ");
        java.util.List<Object> args = new java.util.ArrayList<>();
        append(sql, args, "name", name);
        append(sql, args, "provider", provider);
        append(sql, args, "base_url", baseUrl);
        append(sql, args, "api_key_cipher", apiKeyCipher);
        append(sql, args, "priority", priority);
        append(sql, args, "weight", weight);
        append(sql, args, "retry_policy", retryPolicyJson);
        append(sql, args, "param_mapping", paramMappingJson);
        append(sql, args, "model_catalog", modelCatalogJson);
        append(sql, args, "status", status);
        if (args.isEmpty()) {
            return exists(id);
        }
        sql.setLength(sql.length() - 1); // 去掉尾逗号
        sql.append(" WHERE id = ?");
        args.add(id);
        return jdbc.update(sql.toString(), args.toArray()) > 0;
    }

    private static void append(StringBuilder sql, java.util.List<Object> args, String column, Object value) {
        if (value != null) {
            sql.append(column).append(" = ?,");
            args.add(value);
        }
    }

    public boolean exists(String id) {
        Integer count =
                jdbc.queryForObject("SELECT COUNT(*) FROM business_model_channel WHERE id = ?", Integer.class, id);
        return count != null && count > 0;
    }

    /** 供模型目录读改写使用；必须在调用方事务内持锁至提交。 */
    public ChannelRow findForUpdate(String id) {
        List<ChannelRow> rows = jdbc.query(
                "SELECT " + COLUMNS + " FROM business_model_channel WHERE id = ? FOR UPDATE", ROW_MAPPER, id);
        if (rows.isEmpty()) {
            throw new IllegalArgumentException("渠道不存在：" + id);
        }
        return rows.get(0);
    }

    public List<ChannelRow> list() {
        return jdbc.query(
                "SELECT " + COLUMNS + " FROM business_model_channel ORDER BY priority DESC, id", ROW_MAPPER);
    }

    public List<ChannelRow> listActive() {
        return list().stream().filter(row -> "active".equals(row.status())).toList();
    }
}
