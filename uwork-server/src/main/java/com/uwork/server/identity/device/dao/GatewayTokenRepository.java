package com.uwork.server.identity.device.dao;

import java.sql.Timestamp;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_gateway_token 读写（§6.9 网关令牌：256bit 一次性回显、SHA-256 落 token_hash）。 */
@Repository
public class GatewayTokenRepository {

    public record TokenRow(
            String id,
            String deviceId,
            String tokenHash,
            String status,
            Timestamp revokedAt,
            Timestamp createdAt) {}

    private final JdbcTemplate jdbc;

    public GatewayTokenRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(String id, String deviceId, String tokenHash, String rateLimitJson) {
        jdbc.update(
                "INSERT INTO business_gateway_token (id, device_id, token_hash, rate_limit)"
                        + " VALUES (?, ?, ?, ?)",
                id,
                deviceId,
                tokenHash,
                rateLimitJson);
    }

    public Optional<TokenRow> findById(String id) {
        return jdbc.query(
                        "SELECT id, device_id, token_hash, status, revoked_at, created_at"
                                + " FROM business_gateway_token WHERE id = ?",
                        this::mapRow,
                        id)
                .stream()
                .findFirst();
    }

    public Optional<TokenRow> findByHash(String tokenHash) {
        return jdbc.query(
                        "SELECT id, device_id, token_hash, status, revoked_at, created_at"
                                + " FROM business_gateway_token WHERE token_hash = ?",
                        this::mapRow,
                        tokenHash)
                .stream()
                .findFirst();
    }

    public int revoke(String id) {
        return jdbc.update(
                "UPDATE business_gateway_token SET status = 'revoked', revoked_at = NOW(6)"
                        + " WHERE id = ? AND status = 'active'",
                id);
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
