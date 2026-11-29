package com.uwork.server.modelgateway.channel.dao;

import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_model_overlay 只读写上架状态与默认思考档（默认窗口 tokens 由系统计算，不入库）。 */
@Repository
public class OverlayRepository {

    public record OverlayRow(
            String modelId,
            boolean isAvailable,
            String defaultLevel,
            Timestamp updatedAt) {}

    private final JdbcTemplate jdbc;

    public OverlayRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void upsert(OverlayRow row) {
        jdbc.update(
                "INSERT INTO business_model_overlay (model_id, is_available, default_level)"
                        + " VALUES (?, ?, ?)"
                        + " ON DUPLICATE KEY UPDATE is_available = VALUES(is_available),"
                        + " default_level = VALUES(default_level)",
                row.modelId(), row.isAvailable(), row.defaultLevel());
    }

    public List<OverlayRow> list() {
        return jdbc.query(
                "SELECT model_id, is_available, default_level, updated_at"
                        + " FROM business_model_overlay ORDER BY model_id",
                (rs, i) ->
                        new OverlayRow(
                                rs.getString(1),
                                rs.getBoolean(2),
                                rs.getString(3),
                                rs.getTimestamp(4)));
    }

    public Optional<OverlayRow> find(String modelId) {
        return jdbc.query(
                        "SELECT model_id, is_available, default_level, updated_at"
                                + " FROM business_model_overlay WHERE model_id = ?",
                        (rs, i) ->
                                new OverlayRow(
                                        rs.getString(1),
                                        rs.getBoolean(2),
                                        rs.getString(3),
                                        rs.getTimestamp(4)),
                        modelId)
                .stream()
                .findFirst();
    }
}
