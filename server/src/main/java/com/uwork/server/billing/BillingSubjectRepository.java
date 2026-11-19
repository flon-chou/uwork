package com.uwork.server.billing;

import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_billing_subject 读写（§5.5.1：只存主体状态与版本；行锁＝同主体串行化锚）。 */
@Repository
public class BillingSubjectRepository {

    public record SubjectRow(String ownerType, String ownerId, String status, long version) {}

    private final JdbcTemplate jdbc;

    public BillingSubjectRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** 确保主体行存在（幂等）并 FOR UPDATE 锁定（§5.5.3 统一锁序第一步）。 */
    public SubjectRow lock(String ownerType, String ownerId) {
        // 先锁读（行存在时无插入意向锁参与，避免并发 INSERT IGNORE＋FOR UPDATE 死锁）；缺行才补插
        var existing = find(ownerType, ownerId, true);
        if (existing.isEmpty()) {
            jdbc.update(
                    "INSERT IGNORE INTO business_billing_subject (owner_type, owner_id) VALUES (?, ?)",
                    ownerType,
                    ownerId);
            existing = find(ownerType, ownerId, true);
        }
        return existing.orElseThrow(() -> new IllegalStateException("计费主体行创建失败"));
    }

    private Optional<SubjectRow> find(String ownerType, String ownerId, boolean forUpdate) {
        return jdbc.query(
                        "SELECT owner_type, owner_id, status, version FROM business_billing_subject"
                                + " WHERE owner_type = ? AND owner_id = ?" + (forUpdate ? " FOR UPDATE" : ""),
                        (rs, i) -> new SubjectRow(rs.getString(1), rs.getString(2), rs.getString(3), rs.getLong(4)),
                        ownerType,
                        ownerId)
                .stream()
                .findFirst();
    }

    public Optional<SubjectRow> find(String ownerType, String ownerId) {
        return jdbc.query(
                        "SELECT owner_type, owner_id, status, version FROM business_billing_subject"
                                + " WHERE owner_type = ? AND owner_id = ?",
                        (rs, i) -> new SubjectRow(rs.getString(1), rs.getString(2), rs.getString(3), rs.getLong(4)),
                        ownerType,
                        ownerId)
                .stream()
                .findFirst();
    }

    /** frozen 恢复最小面（§5.5.3：service 方法级恢复＋version 递增＋审计；管理面随阶段 3）。 */
    public int reactivate(String ownerType, String ownerId) {
        return jdbc.update(
                "UPDATE business_billing_subject SET status = 'active', version = version + 1"
                        + " WHERE owner_type = ? AND owner_id = ? AND status = 'frozen'",
                ownerType,
                ownerId);
    }
}
