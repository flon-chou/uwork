package com.uwork.server.identity.device;

import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_device 读写（§7.14 设备身份协议；§2.7.1 DDL——指纹落库、公钥本体不存）。 */
@Repository
public class DeviceRepository {

    public record DeviceRow(
            String id,
            String accountId,
            String fingerprint,
            String name,
            String platform,
            String status) {}

    private final JdbcTemplate jdbc;

    public DeviceRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public DeviceRow insert(String id, String accountId, String fingerprint, String name, String platform) {
        jdbc.update(
                "INSERT INTO business_device (id, account_id, public_key_fingerprint, name, platform)"
                        + " VALUES (?, ?, ?, ?, ?)",
                id,
                accountId,
                fingerprint,
                name,
                platform);
        return new DeviceRow(id, accountId, fingerprint, name, platform, "active");
    }

    public Optional<DeviceRow> findById(String id) {
        return jdbc.query(
                        "SELECT id, account_id, public_key_fingerprint, name, platform, status"
                                + " FROM business_device WHERE id = ?",
                        (rs, i) -> new DeviceRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getString(5),
                                rs.getString(6)),
                        id)
                .stream()
                .findFirst();
    }

    public Optional<DeviceRow> findByAccountAndFingerprint(String accountId, String fingerprint) {
        return jdbc.query(
                        "SELECT id, account_id, public_key_fingerprint, name, platform, status"
                                + " FROM business_device WHERE account_id = ? AND public_key_fingerprint = ?",
                        (rs, i) -> new DeviceRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getString(5),
                                rs.getString(6)),
                        accountId,
                        fingerprint)
                .stream()
                .findFirst();
    }

    /** 内部吊销接口位（§7.14：本阶段无用户界面、不开新端点；US-CLI-67 用户面 P2）。 */
    public int revoke(String id) {
        return jdbc.update(
                "UPDATE business_device SET status = 'revoked' WHERE id = ? AND status = 'active'", id);
    }

    public void touchLastSeen(String id) {
        jdbc.update(
                "UPDATE business_device SET last_seen_at = NOW(6) WHERE id = ?", id);
    }
}
