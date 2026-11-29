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

    /** 原子写入业务默认值并取得行排他锁；SQL 不读取或写入 display_name。 */
    public void upsertDefaults(String modelId, boolean isAvailable, String defaultLevel) {
        jdbc.update(
                "INSERT INTO business_model_overlay (model_id, is_available, default_level)"
                        + " VALUES (?, ?, ?)"
                        + " ON DUPLICATE KEY UPDATE is_available = VALUES(is_available),"
                        + " default_level = VALUES(default_level)",
                modelId, isAvailable, defaultLevel);
    }

    /** 仅在请求显式携带显示名时调用；空值表示恢复自动命名。 */
    public void updateDisplayName(String modelId, String value) {
        jdbc.update(
                "UPDATE business_model_overlay SET display_name = ? WHERE model_id = ?",
                value, modelId);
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

    /** 原子写入后持排他锁重读实际行；此时不存在共享锁升级。 */
    public Optional<OverlayDO> findForUpdate(String modelId) {
        return jdbc.query(
                        "SELECT model_id, is_available, default_level, display_name, updated_at"
                                + " FROM business_model_overlay WHERE model_id = ? FOR UPDATE",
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
