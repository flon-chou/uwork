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

    /** 原子创建默认行或对已有行取得排他锁；不修改任何业务字段。 */
    public void ensureRowForUpdate(String modelId) {
        jdbc.update(
                "INSERT INTO business_model_overlay (model_id) VALUES (?)"
                        + " ON DUPLICATE KEY UPDATE model_id = model_id",
                modelId);
    }

    /** 已持覆盖行排他锁时更新业务默认值；不读取或写入 display_name。 */
    public void updateDefaults(String modelId, boolean isAvailable, String defaultLevel) {
        jdbc.update(
                "UPDATE business_model_overlay SET is_available = ?, default_level = ?"
                        + " WHERE model_id = ?",
                isAvailable, defaultLevel, modelId);
    }

    /** 仅在请求显式携带显示名时调用；空值表示恢复自动命名。 */
    public void updateDisplayName(String modelId, String value) {
        jdbc.update(
                "UPDATE business_model_overlay SET display_name = ? WHERE model_id = ?",
                value, modelId);
    }

    /** 渠道模型移除时清理该模型的业务默认值/显示名覆盖。 */
    public void delete(String modelId) {
        jdbc.update("DELETE FROM business_model_overlay WHERE model_id = ?", modelId);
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

    /** 持排他锁读取当前实际行；调用方须先通过 ensureRowForUpdate 取得同一行锁。 */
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
