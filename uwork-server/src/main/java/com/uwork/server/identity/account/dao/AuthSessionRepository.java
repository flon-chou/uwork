package com.uwork.server.identity.account.dao;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * business_auth_session 读写：稳定会话（一次登录生命周期一行；T02/§3.1 整改计划）。
 * 轮换历史见 {@link RefreshTokenRepository}；正常刷新不撤销会话，仅滚动推进 expires_at。
 * 会话域（channel，V2 增列，软件设计 §7.10）记在稳定会话行：user=公共登录方式签发，
 * admin=运营登录端点签发；轮换沿会话行续签，域不漂移。
 */
@Repository
public class AuthSessionRepository {

    private final JdbcTemplate jdbc;

    public AuthSessionRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record SessionRow(
            String id, String accountId, String channel, String deviceId, int policyVersion,
            Timestamp expiresAt, Timestamp revokedAt) {}

    public void insert(
            String id, String accountId, String channel, int policyVersion, Instant expiresAt) {
        jdbc.update(
                "INSERT INTO business_auth_session (id, account_id, channel, device_id,"
                        + " policy_version, expires_at) VALUES (?, ?, ?, NULL, ?, ?)",
                id,
                accountId,
                channel,
                policyVersion,
                Timestamp.from(expiresAt));
    }

    private static final String SELECT_COLUMNS =
            "SELECT id, account_id, channel, device_id, policy_version, expires_at, revoked_at";

    public Optional<SessionRow> findById(String id) {
        List<SessionRow> rows =
                jdbc.query(
                        SELECT_COLUMNS + " FROM business_auth_session WHERE id = ?",
                        this::mapRow,
                        id);
        return rows.stream().findFirst();
    }

    /** 行锁读（锁序中间层：账号→会话→refresh；刷新/撤销/强制下线共用）。 */
    public Optional<SessionRow> findByIdForUpdate(String id) {
        List<SessionRow> rows =
                jdbc.query(
                        SELECT_COLUMNS + " FROM business_auth_session WHERE id = ? FOR UPDATE",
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

    /** 30 天滚动到期推进（与 refresh 消费同事务；软件设计 §7.5「会话」行）。 */
    public void touchExpiry(String id, Instant expiresAt) {
        jdbc.update(
                "UPDATE business_auth_session SET expires_at = GREATEST(expires_at, ?)"
                        + " WHERE id = ?",
                Timestamp.from(expiresAt),
                id);
    }

    public void revoke(String id, Instant at) {
        jdbc.update(
                "UPDATE business_auth_session SET revoked_at = ? WHERE id = ?"
                        + " AND revoked_at IS NULL",
                Timestamp.from(at),
                id);
    }

    /** 复用检测/策略失效的会话撤销：独立提交，不随后续 401 异常回滚（§3.1 整改计划）。 */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void revokeIndependent(String id, Instant at) {
        revoke(id, at);
    }

    public void revokeAllForAccount(String accountId, Instant at) {
        jdbc.update(
                "UPDATE business_auth_session SET revoked_at = ? WHERE account_id = ?"
                        + " AND revoked_at IS NULL",
                Timestamp.from(at),
                accountId);
    }

    private SessionRow mapRow(java.sql.ResultSet rs, int i) throws java.sql.SQLException {
        return new SessionRow(
                rs.getString(1),
                rs.getString(2),
                rs.getString(3),
                rs.getString(4),
                rs.getInt(5),
                rs.getTimestamp(6),
                rs.getTimestamp(7));
    }

    public String hashOf(String refreshToken) {
        return cn.hutool.crypto.digest.DigestUtil.sha256Hex(refreshToken);
    }
}
