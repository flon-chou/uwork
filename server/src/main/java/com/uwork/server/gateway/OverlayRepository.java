package com.uwork.server.gateway;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_model_overlay 读写（§9.2 四类覆盖；DDL §2.7.1）。 */
@Repository
public class OverlayRepository {

    public record OverlayRow(
            String modelId,
            boolean isAvailable,
            String displayGroup,
            int sortOrder,
            String defaultLevel,
            BigDecimal defaultWindowRatio,
            String levelMapJson,
            boolean thinkingIneffectiveRisk,
            Timestamp updatedAt) {}

    private final JdbcTemplate jdbc;

    public OverlayRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void upsert(OverlayRow row) {
        jdbc.update(
                "INSERT INTO business_model_overlay (model_id, is_available, display_group, sort_order,"
                        + " default_level, default_window_ratio, level_map, thinking_ineffective_risk)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                        + " ON DUPLICATE KEY UPDATE is_available = VALUES(is_available),"
                        + " display_group = VALUES(display_group), sort_order = VALUES(sort_order),"
                        + " default_level = VALUES(default_level),"
                        + " default_window_ratio = VALUES(default_window_ratio),"
                        + " level_map = VALUES(level_map),"
                        + " thinking_ineffective_risk = VALUES(thinking_ineffective_risk)",
                row.modelId(),
                row.isAvailable(),
                row.displayGroup(),
                row.sortOrder(),
                row.defaultLevel(),
                row.defaultWindowRatio(),
                row.levelMapJson(),
                row.thinkingIneffectiveRisk());
    }

    public List<OverlayRow> list() {
        return jdbc.query(
                "SELECT model_id, is_available, display_group, sort_order, default_level,"
                        + " default_window_ratio, level_map, thinking_ineffective_risk, updated_at"
                        + " FROM business_model_overlay ORDER BY sort_order, model_id",
                (rs, i) ->
                        new OverlayRow(
                                rs.getString(1),
                                rs.getBoolean(2),
                                rs.getString(3),
                                rs.getInt(4),
                                rs.getString(5),
                                rs.getBigDecimal(6),
                                rs.getString(7),
                                rs.getBoolean(8),
                                rs.getTimestamp(9)));
    }
}
