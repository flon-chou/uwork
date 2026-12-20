package com.uwork.server.modelgateway.channel.dao;

import com.uwork.server.modelgateway.channel.model.ChannelDO;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/** business_model_channel 读写，技术运行配置由代码适配器解析。 */
@Repository
public class ChannelRepository {


    private static final String COLUMNS =
            "id, name, provider, custom_base_url, custom_protocol, api_key_cipher, model_catalog,"
                    + " status, last_probe_at, last_probe_ok, last_probe_http_status,"
                    + " last_probe_latency_ms, updated_at";

    private static final RowMapper<ChannelDO> ROW_MAPPER = (rs, i) ->
            new ChannelDO(
                    rs.getString(1),
                    rs.getString(2),
                    rs.getString(3),
                    rs.getString(4),
                    rs.getString(5),
                    rs.getBytes(6),
                    rs.getString(7),
                    rs.getString(8),
                    rs.getTimestamp(9),
                    rs.getObject(10) == null ? null : rs.getBoolean(10),
                    rs.getObject(11) == null ? null : rs.getInt(11),
                    rs.getObject(12) == null ? null : rs.getInt(12),
                    rs.getTimestamp(13));

    private final JdbcTemplate jdbc;

    public ChannelRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(ChannelDO row) {
        jdbc.update(
                "INSERT INTO business_model_channel (id, name, provider, custom_base_url,"
                        + " custom_protocol, api_key_cipher, model_catalog, status)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                row.id(),
                row.name(),
                row.provider(),
                row.customBaseUrl(),
                row.customProtocol(),
                row.apiKeyCipher(),
                row.modelCatalogJson(),
                row.status());
    }

    /** 局部更新：null 字段保持原值。 */
    public boolean patch(
            String id,
            String name,
            String customBaseUrl,
            String customProtocol,
            byte[] apiKeyCipher,
            String modelCatalogJson,
            String status) {
        StringBuilder sql = new StringBuilder("UPDATE business_model_channel SET ");
        List<Object> args = new java.util.ArrayList<>();
        append(sql, args, "name", name);
        append(sql, args, "custom_base_url", customBaseUrl);
        append(sql, args, "custom_protocol", customProtocol);
        append(sql, args, "api_key_cipher", apiKeyCipher);
        append(sql, args, "model_catalog", modelCatalogJson);
        append(sql, args, "status", status);
        if (args.isEmpty()) {
            return exists(id);
        }
        sql.setLength(sql.length() - 1);
        sql.append(" WHERE id = ?");
        args.add(id);
        return jdbc.update(sql.toString(), args.toArray()) > 0;
    }

    private static void append(StringBuilder sql, List<Object> args, String column, Object value) {
        if (value != null) {
            sql.append(column).append(" = ?,");
            args.add(value);
        }
    }

    public boolean exists(String id) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_channel WHERE id = ?", Integer.class, id);
        return count != null && count > 0;
    }

    /**
     * 按供应商标识取渠道（渠道与供应商一对一）。比较交由列的排序规则，与唯一键
     * uq_model_channel_provider 的判重口径一致；渠道表最多一行命中。
     */
    public Optional<ChannelDO> findByProvider(String provider) {
        return jdbc.query(
                        "SELECT " + COLUMNS + " FROM business_model_channel WHERE provider = ? LIMIT 1",
                        ROW_MAPPER,
                        provider)
                .stream()
                .findFirst();
    }

    public ChannelDO find(String id) {
        return jdbc.query(
                        "SELECT " + COLUMNS + " FROM business_model_channel WHERE id = ?", ROW_MAPPER, id)
                .stream()
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("渠道不存在：" + id));
    }

    /** 模型目录读改写必须在调用方事务内持锁至提交。 */
    public ChannelDO findForUpdate(String id) {
        return jdbc.query(
                        "SELECT " + COLUMNS + " FROM business_model_channel WHERE id = ? FOR UPDATE",
                        ROW_MAPPER, id)
                .stream()
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("渠道不存在：" + id));
    }

    public List<ChannelDO> list() {
        return jdbc.query(
                "SELECT " + COLUMNS + " FROM business_model_channel ORDER BY created_at, id", ROW_MAPPER);
    }

    public List<ChannelDO> listActive() {
        return jdbc.query(
                "SELECT " + COLUMNS + " FROM business_model_channel WHERE status = 'active'"
                        + " ORDER BY created_at, id",
                ROW_MAPPER);
    }

    public void updateProbe(
            String id,
            Timestamp checkedAt,
            boolean ok,
            Integer httpStatus,
            int latencyMs) {
        jdbc.update(
                "UPDATE business_model_channel SET last_probe_at = ?, last_probe_ok = ?,"
                        + " last_probe_http_status = ?, last_probe_latency_ms = ? WHERE id = ?",
                checkedAt,
                ok,
                httpStatus,
                latencyMs,
                id);
    }
}
