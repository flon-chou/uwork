package com.uwork.server.commerce.billing.dao;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_credit_lot 读写（lot 为唯一可变余额载体，§5.5.1）。 */
@Repository
public class CreditLotRepository {

    public record LotRow(
            String id,
            String ownerType,
            String ownerId,
            String source,
            BigDecimal amount,
            BigDecimal remaining,
            String status,
            Instant expiresAt,
            Instant createdAt) {}

    private final JdbcTemplate jdbc;

    public CreditLotRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(String id, String ownerType, String ownerId, String source, BigDecimal amount,
            Instant expiresAt, String rateSnapshotJson) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " status, expires_at, rate_snapshot) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)",
                id,
                ownerType,
                ownerId,
                source,
                amount,
                amount,
                expiresAt == null ? null : Timestamp.from(expiresAt),
                rateSnapshotJson);
    }

    /** 有效 lot 锁序读：FIFO（expires_at/created_at/id，无期限最后；§5.4.2/§5.9）。 */
    public List<LotRow> lockEffective(String ownerType, String ownerId, Instant at) {
        return jdbc.query(
                "SELECT id, owner_type, owner_id, source, amount, remaining, status, expires_at, created_at"
                        + " FROM business_credit_lot WHERE owner_type = ? AND owner_id = ?"
                        + " AND status = 'active' AND remaining > 0 AND (expires_at IS NULL OR expires_at > ?)"
                        + " ORDER BY expires_at IS NULL, expires_at, created_at, id FOR UPDATE",
                (rs, i) ->
                        new LotRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getBigDecimal(5),
                                rs.getBigDecimal(6),
                                rs.getString(7),
                                rs.getTimestamp(8) == null ? null : rs.getTimestamp(8).toInstant(),
                                rs.getTimestamp(9).toInstant()),
                ownerType,
                ownerId,
                Timestamp.from(at));
    }

    public void updateRemaining(String id, BigDecimal newRemaining) {
        jdbc.update(
                "UPDATE business_credit_lot SET remaining = ? WHERE id = ? AND remaining >= ?",
                newRemaining,
                id,
                newRemaining);
    }

    public List<LotRow> listAll(String ownerType, String ownerId) {
        return jdbc.query(
                "SELECT id, owner_type, owner_id, source, amount, remaining, status, expires_at, created_at"
                        + " FROM business_credit_lot WHERE owner_type = ? AND owner_id = ?",
                (rs, i) ->
                        new LotRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getBigDecimal(5),
                                rs.getBigDecimal(6),
                                rs.getString(7),
                                rs.getTimestamp(8) == null ? null : rs.getTimestamp(8).toInstant(),
                                rs.getTimestamp(9).toInstant()),
                ownerType,
                ownerId);
    }
}
