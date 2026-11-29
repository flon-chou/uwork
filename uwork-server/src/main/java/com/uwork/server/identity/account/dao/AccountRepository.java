package com.uwork.server.identity.account.dao;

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

    // ===== 运营账号管理（US-PLT-18；软件设计 §7.8/§7.10）=====

    /** 运营账号列表行（管理端 /accounts 视图；元数据级，不含凭据）。 */
    public record AdminAccountRow(
            String id,
            String primaryEmail,
            String displayName,
            String status,
            String platformRole,
            java.sql.Timestamp createdAt) {}

    private static final String ADMIN_ACCOUNT_COLUMNS =
            "id, primary_email, display_name, status, platform_role, created_at";

    /**
     * 运营账号列表：邮箱前缀检索（LIKE 元字符按字面量处理），创建时间倒序至多 200 行；
     * 已注销（merged）账号不列（与寻址 404 同口径，不暴露其存在性）。
     */
    public List<AdminAccountRow> searchByEmailPrefix(String normalizedPrefix) {
        return jdbc.query(
                "SELECT " + ADMIN_ACCOUNT_COLUMNS + " FROM business_account"
                        + " WHERE status <> 'merged' AND primary_email LIKE ?"
                        + " ORDER BY created_at DESC, id LIMIT 200",
                AccountRepository::mapAdminAccount,
                escapeLike(normalizedPrefix) + "%");
    }

    /** 目标账号行锁读（当前读：锁内判定依据最新已提交值，不受可重复读快照影响）。 */
    public Optional<AdminAccountRow> findAdminAccountByIdForUpdate(String accountId) {
        return jdbc.query(
                        "SELECT " + ADMIN_ACCOUNT_COLUMNS + " FROM business_account"
                                + " WHERE id = ? FOR UPDATE",
                        AccountRepository::mapAdminAccount,
                        accountId)
                .stream()
                .findFirst();
    }

    /**
     * 全部运营账号行锁读（按 id 排序，互相回收/停用经此串行化）：结果集即最新已提交的 operator 集合，
     * 「在任计数」须由本结果集得出（同事务内再做普通 COUNT 会读到旧快照）。
     */
    public List<AdminAccountRow> lockOperatorsForUpdate() {
        return jdbc.query(
                "SELECT " + ADMIN_ACCOUNT_COLUMNS + " FROM business_account"
                        + " WHERE platform_role = 'operator' ORDER BY id FOR UPDATE",
                AccountRepository::mapAdminAccount);
    }

    public int updatePlatformRole(String accountId, String platformRole) {
        return jdbc.update(
                "UPDATE business_account SET platform_role = ? WHERE id = ?", platformRole, accountId);
    }

    /** 停用（§7.10：全端登录与令牌刷新被拒；会话撤销由调用方同事务执行）。 */
    public int disable(String accountId) {
        return jdbc.update(
                "UPDATE business_account SET status = 'disabled', locked_until = NULL WHERE id = ?",
                accountId);
    }

    /** 恢复（置回 active 并清锁定期；会话不复活，须重新登录）。 */
    public int restore(String accountId) {
        return jdbc.update(
                "UPDATE business_account SET status = 'active', locked_until = NULL WHERE id = ?",
                accountId);
    }

    /** 运营入口改密（最小闭环）：只换哈希，不递增 policy_version——当前会话不强制失效（§7.10）。 */
    public int updatePassword(String accountId, String passwordHash) {
        return jdbc.update(
                "UPDATE business_account SET password_hash = ? WHERE id = ?", passwordHash, accountId);
    }

    private static AdminAccountRow mapAdminAccount(java.sql.ResultSet rs, int i)
            throws java.sql.SQLException {
        return new AdminAccountRow(
                rs.getString(1),
                rs.getString(2),
                rs.getString(3),
                rs.getString(4),
                rs.getString(5),
                rs.getTimestamp(6));
    }

    /** LIKE 通配符转义（MySQL 默认转义符为反斜杠）：检索串中的 % 与 _ 按字面量匹配。 */
    private static String escapeLike(String value) {
        return value == null
                ? ""
                : value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }
}
