package com.uwork.server.identity.account.dao;

import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** system_auth_config 读写（表 DDL 真源=软件设计 §2.7.1；取最大版本行；写入=版本化新行）。 */
@Repository
public class AuthConfigRepository {

    private final JdbcTemplate jdbc;

    public AuthConfigRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record AuthConfigRow(
            int version,
            String loginMethodsJson,
            String registrationJson,
            String loginPageJson,
            String updatedBy) {}

    public Optional<AuthConfigRow> loadLatest() {
        List<AuthConfigRow> rows =
                jdbc.query(
                        "SELECT version, login_methods, registration, login_page, updated_by"
                                + " FROM system_auth_config ORDER BY version DESC LIMIT 1",
                        (rs, i) ->
                                new AuthConfigRow(
                                        rs.getInt(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getString(4),
                                        rs.getString(5)));
        return rows.stream().findFirst();
    }

    /** 版本化写入（version+1 新行；管理端唯一写入口）。 */
    public void insert(
            int version,
            String loginMethodsJson,
            String registrationJson,
            String loginPageJson,
            String updatedBy) {
        jdbc.update(
                "INSERT INTO system_auth_config (version, login_methods, registration, login_page,"
                        + " updated_by) VALUES (?, ?, ?, ?, ?)",
                version,
                loginMethodsJson,
                registrationJson,
                loginPageJson,
                updatedBy);
    }
}
