package com.uwork.server.identity.account.dao;

import com.uwork.server.identity.account.service.SessionService;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/**
 * business_auth_refresh_token 读写：轮换历史（T02；§3.1 整改计划登记，DDL §2.7.1）。
 * 仅封装持久化；策略与锁序在 {@link SessionService}。
 */
@Repository
public class RefreshTokenRepository {

    private final JdbcTemplate jdbc;

    public RefreshTokenRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record TokenRow(
            String id,
            String sessionId,
            String tokenHash,
            String parentId,
            Timestamp consumedAt,
            Timestamp expiresAt) {}

    public void insert(
            String id, String sessionId, String tokenHash, String parentId, Instant expiresAt) {
        jdbc.update(
                "INSERT INTO business_auth_refresh_token (id, session_id, token_hash, parent_id,"
                        + " expires_at) VALUES (?, ?, ?, ?, ?)",
                id,
                sessionId,
                tokenHash,
                parentId,
                Timestamp.from(expiresAt));
    }

    public Optional<TokenRow> findByTokenHash(String tokenHash) {
        List<TokenRow> rows =
                jdbc.query(
                        "SELECT id, session_id, token_hash, parent_id, consumed_at, expires_at"
                                + " FROM business_auth_refresh_token WHERE token_hash = ?",
                        this::mapRow,
                        tokenHash);
        return rows.stream().findFirst();
    }

    /** 原子消费：仅未消费行更新成功；复用检测以返回 0 为准（§3.1）。 */
    public boolean consume(String id, Instant at) {
        return jdbc.update(
                        "UPDATE business_auth_refresh_token SET consumed_at = ?"
                                + " WHERE id = ? AND consumed_at IS NULL",
                        Timestamp.from(at),
                        id)
                > 0;
    }

    private TokenRow mapRow(java.sql.ResultSet rs, int i) throws java.sql.SQLException {
        return new TokenRow(
                rs.getString(1),
                rs.getString(2),
                rs.getString(3),
                rs.getString(4),
                rs.getTimestamp(5),
                rs.getTimestamp(6));
    }
}
