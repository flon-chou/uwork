package com.uwork.server.commerce.billing.dao;

import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_organization_member_quota 读写（§5.9 组织成员额度行；硬边界）。 */
@Repository
public class MemberQuotaRepository {

    public record QuotaRow(
            String id, String organizationId, String accountId, String period,
            BigDecimal quotaCredits, BigDecimal usedCredits) {}

    private final JdbcTemplate jdbc;

    public MemberQuotaRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(String id, String organizationId, String accountId, String period, BigDecimal quotaCredits) {
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id, period,"
                        + " quota_credits, used_credits) VALUES (?, ?, ?, ?, ?, 0)",
                id,
                organizationId,
                accountId,
                period,
                quotaCredits);
    }

    /** 行锁读取（锁序第二步；§5.5.2-6）。 */
    public Optional<QuotaRow> lock(String organizationId, String accountId, String period) {
        return jdbc.query(
                        "SELECT id, organization_id, account_id, period, quota_credits, used_credits"
                                + " FROM business_organization_member_quota WHERE organization_id = ?"
                                + " AND account_id = ? AND period = ? FOR UPDATE",
                        (rs, i) -> new QuotaRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getBigDecimal(5),
                                rs.getBigDecimal(6)),
                        organizationId,
                        accountId,
                        period)
                .stream()
                .findFirst();
    }

    public Optional<QuotaRow> find(String organizationId, String accountId, String period) {
        return jdbc.query(
                        "SELECT id, organization_id, account_id, period, quota_credits, used_credits"
                                + " FROM business_organization_member_quota WHERE organization_id = ?"
                                + " AND account_id = ? AND period = ?",
                        (rs, i) -> new QuotaRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getBigDecimal(5),
                                rs.getBigDecimal(6)),
                        organizationId,
                        accountId,
                        period)
                .stream()
                .findFirst();
    }

    public void addUsed(String id, BigDecimal delta) {
        jdbc.update(
                "UPDATE business_organization_member_quota SET used_credits = used_credits + ? WHERE id = ?",
                delta,
                id);
    }

    /** 配置写路径（T05；§5.9：幂等 upsert，新行 used=0；降低低于已用由调用方预检拒绝）。 */
    public void upsertConfig(
            String organizationId, String accountId, String period, BigDecimal quotaCredits) {
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits, used_credits) VALUES (?, ?, ?, ?, ?, 0)"
                        + " ON DUPLICATE KEY UPDATE quota_credits = VALUES(quota_credits)",
                ShortId.next(),
                organizationId,
                accountId,
                period,
                quotaCredits);
    }
}
