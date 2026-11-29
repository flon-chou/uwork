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

    /**
     * 加锁前原子确保覆盖行存在；INSERT IGNORE 并发同键安全，避免缺行 FOR UPDATE 间隙锁互卡。
     * 返回本次是否新建，供调用方保留原缺行时的审计前值语义。
     */
    public boolean ensureRow(String modelId) {
        return jdbc.update(
                "INSERT IGNORE INTO business_model_overlay (model_id) VALUES (?)",
                modelId) == 1;
    }

    /** 写入业务默认值；缺省 display_name 字段时，更新分支绝不触碰现有显示名覆盖。 */
    public void upsert(OverlayDO row, boolean displayNamePresent) {
        jdbc.update(
                "INSERT INTO business_model_overlay (model_id, is_available, default_level, display_name)"
                        + " VALUES (?, ?, ?, ?)"
                        + " ON DUPLICATE KEY UPDATE is_available = VALUES(is_available),"
                        + " default_level = VALUES(default_level),"
                        + " display_name = IF(?, VALUES(display_name), display_name)",
                row.modelId(), row.isAvailable(), row.defaultLevel(), row.displayName(),
                displayNamePresent);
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

    /** 读改写必须在调用方事务内持锁至提交，避免并发发布使用过期的显示名覆盖。 */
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
