package com.uwork.server.auth;

import java.util.List;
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
        return findBy("primary_email", normalizedEmail);
    }

    public Optional<AccountRow> findById(String accountId) {
        return findBy("id", accountId);
    }

    /** 行锁读（锁序第一层：账号→稳定会话→refresh；刷新/撤销/强制下线共用，T02 §3.1）。 */
    public Optional<AccountRow> findByIdForUpdate(String accountId) {
        var rows =
                jdbc.query(
                        "SELECT id, primary_email, password_hash, display_name, policy_version,"
                                + " status, locked_until FROM business_account WHERE id = ?"
                                + " FOR UPDATE",
                        (rs, i) ->
                                new AccountRow(
                                        rs.getString(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getString(4),
                                        rs.getInt(5),
                                        rs.getString(6),
                                        rs.getTimestamp(7)),
                        accountId);
        return rows.stream().findFirst();
    }

    private Optional<AccountRow> findBy(String column, String value) {
        var rows =
                jdbc.query(
                        "SELECT id, primary_email, password_hash, display_name, policy_version,"
                                + " status, locked_until FROM business_account WHERE " + column
                                + " = ?",
                        (rs, i) ->
                                new AccountRow(
                                        rs.getString(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getString(4),
                                        rs.getInt(5),
                                        rs.getString(6),
                                        rs.getTimestamp(7)),
                        value);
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

    public void lock(String id, java.time.Instant until) {
        jdbc.update(
                "UPDATE business_account SET status = 'locked', locked_until = ? WHERE id = ?",
                java.sql.Timestamp.from(until),
                id);
    }

    public void unlock(String id) {
        jdbc.update(
                "UPDATE business_account SET status = 'active', locked_until = NULL WHERE id = ?",
                id);
    }

    public void updatePasswordAndBumpPolicy(String id, String passwordHash) {
        jdbc.update(
                "UPDATE business_account SET password_hash = ?, policy_version = policy_version + 1"
                        + " WHERE id = ?",
                passwordHash,
                id);
    }

    /** 平台角色（US-PLT-01 拦截器校验；§7.10 权限模型两态 none/operator）。 */
    public String findPlatformRole(String accountId) {
        List<String> roles =
                jdbc.query(
                        "SELECT platform_role FROM business_account WHERE id = ?",
                        (rs, i) -> rs.getString(1),
                        accountId);
        return roles.isEmpty() ? null : roles.get(0);
    }
}
