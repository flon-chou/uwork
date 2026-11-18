package com.uwork.server.auth;

import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_account 读写（DDL 真源=软件设计 §2.7.1）。 */
@Repository
public class AccountRepository {

    private final JdbcTemplate jdbc;

    public AccountRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public boolean existsByEmail(String normalizedEmail) {
        Boolean found =
                jdbc.queryForObject(
                        "SELECT COUNT(*) > 0 FROM business_account WHERE primary_email = ?",
                        Boolean.class,
                        normalizedEmail);
        return Boolean.TRUE.equals(found);
    }

    public record AccountRow(
            String id,
            String primaryEmail,
            String passwordHash,
            String displayName,
            int policyVersion,
            String status,
            java.sql.Timestamp lockedUntil) {}

    public Optional<AccountRow> findByEmail(String normalizedEmail) {
        var rows =
                jdbc.query(
                        "SELECT id, primary_email, password_hash, display_name, policy_version,"
                                + " status, locked_until FROM business_account WHERE primary_email = ?",
                        (rs, i) ->
                                new AccountRow(
                                        rs.getString(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getString(4),
                                        rs.getInt(5),
                                        rs.getString(6),
                                        rs.getTimestamp(7)),
                        normalizedEmail);
        return rows.stream().findFirst();
    }

    public void insert(
            String id,
            String normalizedEmail,
            String passwordHash,
            String displayName,
            java.sql.Timestamp verifiedAt) {
        jdbc.update(
                "INSERT INTO business_account (id, primary_email, email_verified_at, password_hash,"
                        + " display_name, status) VALUES (?, ?, ?, ?, ?, 'active')",
                id,
                normalizedEmail,
                verifiedAt,
                passwordHash,
                displayName);
    }
}
