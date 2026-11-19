package com.uwork.server.auth;

import cn.hutool.crypto.digest.DigestUtil;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_auth_session 读写：签发、轮换、复用检测与批量吊销（软件设计 §7.5「会话」行）。 */
@Repository
public class AuthSessionRepository {

    private final JdbcTemplate jdbc;

    public AuthSessionRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record SessionRow(
            String id,
            String accountId,
            String deviceId,
            String familyId,
            String rotatedFrom,
            String refreshTokenHash,
            int policyVersion,
            Timestamp expiresAt,
            Timestamp revokedAt) {}

    public void insert(
            String id,
            String accountId,
            String familyId,
            String rotatedFrom,
            String refreshTokenHash,
            int policyVersion,
            Instant expiresAt) {
        jdbc.update(
                "INSERT INTO business_auth_session (id, account_id, device_id, family_id,"
                        + " rotated_from, refresh_token_hash, policy_version, expires_at)"
                        + " VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
                id,
                accountId,
                familyId,
                rotatedFrom,
                refreshTokenHash,
                policyVersion,
                Timestamp.from(expiresAt));
    }

    public Optional<SessionRow> findByRefreshHash(String refreshTokenHash) {
        List<SessionRow> rows =
                jdbc.query(
                        "SELECT id, account_id, device_id, family_id, rotated_from, refresh_token_hash,"
                                + " policy_version, expires_at, revoked_at"
                                + " FROM business_auth_session WHERE refresh_token_hash = ?"
                                + " ORDER BY created_at DESC LIMIT 1",
                        this::mapRow,
                        refreshTokenHash);
        return rows.stream().findFirst();
    }

    public Optional<SessionRow> findById(String id) {
        List<SessionRow> rows =
                jdbc.query(
                        "SELECT id, account_id, device_id, family_id, rotated_from, refresh_token_hash,"
                                + " policy_version, expires_at, revoked_at"
                                + " FROM business_auth_session WHERE id = ?",
                        this::mapRow,
                        id);
        return rows.stream().findFirst();
    }

    /** 桌面会话绑定设备（§2.7.1 DDL 注释「桌面会话必填」；设备注册时绑定，幂等）。 */
    public int bindDevice(String sessionId, String deviceId) {
        return jdbc.update(
                "UPDATE business_auth_session SET device_id = ? WHERE id = ? AND device_id IS NULL",
                deviceId,
                sessionId);
    }

    private SessionRow mapRow(java.sql.ResultSet rs, int i) throws java.sql.SQLException {
        return new SessionRow(
                rs.getString(1),
                rs.getString(2),
                rs.getString(3),
                rs.getString(4),
                rs.getString(5),
                rs.getString(6),
                rs.getInt(7),
                rs.getTimestamp(8),
                rs.getTimestamp(9));
    }

    public void revoke(String id, Instant at) {
        jdbc.update(
                "UPDATE business_auth_session SET revoked_at = ? WHERE id = ?"
                        + " AND revoked_at IS NULL",
                Timestamp.from(at),
                id);
    }

    public void revokeFamily(String familyId, Instant at) {
        jdbc.update(
                "UPDATE business_auth_session SET revoked_at = ? WHERE family_id = ?"
                        + " AND revoked_at IS NULL",
                Timestamp.from(at),
                familyId);
    }

    public void revokeAllForAccount(String accountId, Instant at) {
        jdbc.update(
                "UPDATE business_auth_session SET revoked_at = ? WHERE account_id = ?"
                        + " AND revoked_at IS NULL",
                Timestamp.from(at),
                accountId);
    }

    public String hashOf(String refreshToken) {
        return DigestUtil.sha256Hex(refreshToken);
    }
}
