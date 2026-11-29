package com.uwork.server.commerce.billing.dao;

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

    /**
     * 首触幂等初始化（T07 F19；§5.5.3）：在进入业务锁事务「之前」调用——纯 INSERT IGNORE
     * 并发同键安全（唯一键兜底、无缺失行 gap 锁竞争），不与 FOR UPDATE 同事务。
     */
    public void ensure(String ownerType, String ownerId) {
        jdbc.update(
                "INSERT IGNORE INTO business_billing_subject (owner_type, owner_id) VALUES (?, ?)",
                ownerType,
                ownerId);
    }

    /** 主体行锁（锁序第一步；行须已由 ensure 初始化）。 */
    public SubjectRow lock(String ownerType, String ownerId) {
        return find(ownerType, ownerId, true)
                .orElseThrow(() -> new IllegalStateException(
                        "计费主体行缺失（ensure 未先行）：" + ownerType + "/" + ownerId));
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
