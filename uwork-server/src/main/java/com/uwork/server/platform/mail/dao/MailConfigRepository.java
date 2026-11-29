package com.uwork.server.platform.mail.dao;

import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** system_email_config 访问层（§7.13 Q-5 裁定登记的版本化行；DDL 真源=§2.7.1）。 */
@Repository
public class MailConfigRepository {

    public record MailConfigRow(
            int version,
            String providerType,
            String connectionJson,
            byte[] credentialCipher,
            String fromEmail,
            String fromDisplay,
            String updatedBy,
            java.sql.Timestamp updatedAt) {}

    private final JdbcTemplate jdbc;

    public MailConfigRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<MailConfigRow> loadLatest() {
        List<MailConfigRow> rows =
                jdbc.query(
                        "SELECT version, provider_type, connection, credential_cipher, from_email,"
                                + " from_display, updated_by, updated_at FROM system_email_config"
                                + " ORDER BY version DESC LIMIT 1",
                        (rs, i) ->
                                new MailConfigRow(
                                        rs.getInt(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getBytes(4),
                                        rs.getString(5),
                                        rs.getString(6),
                                        rs.getString(7),
                                        rs.getTimestamp(8)));
        return rows.stream().findFirst();
    }

    public void insert(MailConfigRow row) {
        jdbc.update(
                "INSERT INTO system_email_config (version, provider_type, connection,"
                        + " credential_cipher, from_email, from_display, updated_by) VALUES (?, ?, ?,"
                        + " ?, ?, ?, ?)",
                row.version(),
                row.providerType(),
                row.connectionJson(),
                row.credentialCipher(),
                row.fromEmail(),
                row.fromDisplay(),
                row.updatedBy());
    }
}
