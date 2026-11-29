package com.uwork.server.modelgateway.channel.dao;

import com.uwork.server.modelgateway.channel.model.OverlayDO;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_model_overlay 读写上架状态、默认思考档与可空显示名覆盖。 */
@Repository
public class OverlayRepository {


    private final JdbcTemplate jdbc;

    public OverlayRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void upsert(OverlayDO row) {
        jdbc.update(
                "INSERT INTO business_model_overlay (model_id, is_available, default_level, display_name)"
                        + " VALUES (?, ?, ?, ?)"
                        + " ON DUPLICATE KEY UPDATE is_available = VALUES(is_available),"
                        + " default_level = VALUES(default_level), display_name = VALUES(display_name)",
                row.modelId(), row.isAvailable(), row.defaultLevel(), row.displayName());
    }

    public List<OverlayDO> list() {
        return jdbc.query(
                "SELECT model_id, is_available, default_level, display_name, updated_at"
                        + " FROM business_model_overlay ORDER BY model_id",
                (rs, i) ->
                        new OverlayDO(
                                rs.getString(1),
                                rs.getBoolean(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getTimestamp(5)));
    }

    public Optional<OverlayDO> find(String modelId) {
        return jdbc.query(
                        "SELECT model_id, is_available, default_level, display_name, updated_at"
                                + " FROM business_model_overlay WHERE model_id = ?",
                        (rs, i) ->
                                new OverlayDO(
                                        rs.getString(1),
                                        rs.getBoolean(2),
                                        rs.getString(3),
                                        rs.getString(4),
                                        rs.getTimestamp(5)),
                        modelId)
                .stream()
                .findFirst();
    }
}
