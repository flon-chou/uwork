package com.uwork.server.catalog.dao;

import com.uwork.server.catalog.model.CapabilityImportRequestDO;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Repository;

/**
 * business_capability_import_request 读写（DDL 真源=软件设计 §2.7.1，V12 落地）。
 * 主键 (actor_account_id, idempotency_key)；同一操作者同 key 仅一行。
 */
@Repository
public class CapabilityImportRequestRepository {

    private static final String SELECT_COLUMNS =
            "actor_account_id, idempotency_key, source_type, request_hash, status,"
                    + " result_json, created_at, completed_at";

    private final JdbcTemplate jdbc;

    public CapabilityImportRequestRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<CapabilityImportRequestDO> find(String actorAccountId, String idempotencyKey) {
        return jdbc.query(
                        "SELECT " + SELECT_COLUMNS
                                + " FROM business_capability_import_request"
                                + " WHERE actor_account_id = ? AND idempotency_key = ?",
                        (rs, i) -> new CapabilityImportRequestDO(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getString(5),
                                rs.getString(6),
                                rs.getTimestamp(7),
                                rs.getTimestamp(8)),
                        actorAccountId,
                        idempotencyKey)
                .stream()
                .findFirst();
    }

    /** 插入 processing 行；主键冲突抛 DuplicateKeyException，由幂等服务转为重放/冲突判定。 */
    public void insertProcessing(
            String actorAccountId,
            String idempotencyKey,
            String sourceType,
            String requestHash,
            String resultJson) {
        jdbc.update(
                "INSERT INTO business_capability_import_request (actor_account_id, idempotency_key,"
                        + " source_type, request_hash, status, result_json)"
                        + " VALUES (?, ?, ?, ?, 'processing', ?)",
                actorAccountId,
                idempotencyKey,
                sourceType,
                requestHash,
                resultJson);
    }

    /** 完成状态机：processing → succeeded/partial/failed，写结果与完成时间。 */
    public void complete(
            String actorAccountId,
            String idempotencyKey,
            String status,
            String resultJson,
            Timestamp completedAt) {
        jdbc.update(
                "UPDATE business_capability_import_request SET status = ?, result_json = ?,"
                        + " completed_at = ? WHERE actor_account_id = ? AND idempotency_key = ?",
                status,
                resultJson,
                completedAt,
                actorAccountId,
                idempotencyKey);
    }

    /** 按状态计数（运维/审计用）。 */
    public List<CapabilityImportRequestDO> listByActor(String actorAccountId, int limit) {
        return jdbc.query(
                "SELECT " + SELECT_COLUMNS
                        + " FROM business_capability_import_request WHERE actor_account_id = ?"
                        + " ORDER BY created_at DESC LIMIT "
                        + Math.max(1, limit),
                (rs, i) -> new CapabilityImportRequestDO(
                        rs.getString(1),
                        rs.getString(2),
                        rs.getString(3),
                        rs.getString(4),
                        rs.getString(5),
                        rs.getString(6),
                        rs.getTimestamp(7),
                        rs.getTimestamp(8)),
                actorAccountId);
    }
}
