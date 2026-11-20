package com.uwork.server.plan;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_plan / business_plan_version / business_plan_version_limit 读写（DDL 真源=§2.7.1）。 */
@Repository
public class PlanRepository {

    public record PlanRow(String id, String code, String audience, String status) {}

    public record PlanVersionRow(
            String id,
            String planId,
            int version,
            BigDecimal price,
            String currency,
            String billingCycle,
            BigDecimal creditsIncluded,
            BigDecimal bonusCredits,
            Integer validityDays,
            Integer seatCount,
            String status,
            Timestamp publishedAt) {}

    public record LimitRow(String id, String planVersionId, String limitKey, BigDecimal limitValue) {}

    private final JdbcTemplate jdbc;

    public PlanRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insertPlan(PlanRow row) {
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES (?, ?, ?, ?)",
                row.id(), row.code(), row.audience(), row.status());
    }

    public List<PlanRow> listPlans(String audience) {
        return jdbc.query(
                "SELECT id, code, audience, status FROM business_plan"
                        + (audience == null || audience.isBlank() ? "" : " WHERE audience = ?")
                        + " ORDER BY code",
                (rs, i) -> new PlanRow(rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4)),
                audience == null || audience.isBlank() ? new Object[0] : new Object[] {audience});
    }

    public Optional<PlanRow> findPlan(String planId) {
        return jdbc.query(
                        "SELECT id, code, audience, status FROM business_plan WHERE id = ?",
                        (rs, i) -> new PlanRow(rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4)),
                        planId)
                .stream()
                .findFirst();
    }

    public int updatePlanStatus(String planId, String status) {
        return jdbc.update("UPDATE business_plan SET status = ? WHERE id = ?", status, planId);
    }

    public void insertVersion(PlanVersionRow row) {
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, bonus_credits, validity_days, seat_count, status)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row.id(),
                row.planId(),
                row.version(),
                row.price(),
                row.currency(),
                row.billingCycle(),
                row.creditsIncluded(),
                row.bonusCredits(),
                row.validityDays(),
                row.seatCount(),
                row.status());
    }

    public boolean versionExists(String planId, int version) {
        Boolean found =
                jdbc.queryForObject(
                        "SELECT COUNT(*) > 0 FROM business_plan_version WHERE plan_id = ? AND version = ?",
                        Boolean.class,
                        planId,
                        version);
        return Boolean.TRUE.equals(found);
    }

    public List<PlanVersionRow> listVersions(String planId) {
        return jdbc.query(
                "SELECT id, plan_id, version, price, currency, billing_cycle, credits_included,"
                        + " bonus_credits, validity_days, seat_count, status, published_at"
                        + " FROM business_plan_version WHERE plan_id = ? ORDER BY version DESC",
                (rs, i) -> new PlanVersionRow(
                        rs.getString(1),
                        rs.getString(2),
                        rs.getInt(3),
                        rs.getBigDecimal(4),
                        rs.getString(5),
                        rs.getString(6),
                        rs.getBigDecimal(7),
                        rs.getBigDecimal(8),
                        rs.getObject(9) == null ? null : rs.getInt(9),
                        rs.getObject(10) == null ? null : rs.getInt(10),
                        rs.getString(11),
                        rs.getTimestamp(12)),
                planId);
    }

    public Optional<PlanVersionRow> findVersion(String planId, int version) {
        return jdbc.query(
                        "SELECT id, plan_id, version, price, currency, billing_cycle, credits_included,"
                                + " bonus_credits, validity_days, seat_count, status, published_at"
                                + " FROM business_plan_version WHERE plan_id = ? AND version = ?",
                        (rs, i) -> new PlanVersionRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getInt(3),
                                rs.getBigDecimal(4),
                                rs.getString(5),
                                rs.getString(6),
                                rs.getBigDecimal(7),
                                rs.getBigDecimal(8),
                                rs.getObject(9) == null ? null : rs.getInt(9),
                                rs.getObject(10) == null ? null : rs.getInt(10),
                                rs.getString(11),
                                rs.getTimestamp(12)),
                        planId,
                        version)
                .stream()
                .findFirst();
    }

    /** 条件状态更新（T10 发布 CAS）：影响行数判定成功，0＝预期状态不满足（PUBLISH_STATE_CONFLICT）。 */
    public int casVersionStatus(String planId, int version, String expected, String next) {
        return jdbc.update(
                "UPDATE business_plan_version SET status = ?, published_at = CASE WHEN ? = 'published'"
                        + " THEN NOW(6) ELSE published_at END WHERE plan_id = ? AND version = ?"
                        + " AND status = ?",
                next,
                next,
                planId,
                version,
                expected);
    }

    /** 套餐级条件状态更新（父实体随版本发布流转）。 */
    public int casPlanStatus(String planId, String expected, String next) {
        return jdbc.update(
                "UPDATE business_plan SET status = ? WHERE id = ? AND status = ?",
                next,
                planId,
                expected);
    }

    /** 多合法前态版本条件更新（退役：draft/published→retired）。 */
    public int casVersionStatusMulti(String planId, int version, List<String> expected, String next) {
        String inClause = expected.stream().map(e -> "?").collect(java.util.stream.Collectors.joining(","));
        Object[] args = new Object[expected.size() + 3];
        args[0] = next;
        args[1] = planId;
        args[2] = version;
        for (int i = 0; i < expected.size(); i++) {
            args[3 + i] = expected.get(i);
        }
        return jdbc.update(
                "UPDATE business_plan_version SET status = ? WHERE plan_id = ? AND version = ?"
                        + " AND status IN (" + inClause + ")",
                args);
    }

    /** 多合法前态套餐条件更新。 */
    public int casPlanStatusMulti(String planId, List<String> expected, String next) {
        String inClause = expected.stream().map(e -> "?").collect(java.util.stream.Collectors.joining(","));
        Object[] args = new Object[expected.size() + 2];
        args[0] = next;
        args[1] = planId;
        for (int i = 0; i < expected.size(); i++) {
            args[2 + i] = expected.get(i);
        }
        return jdbc.update(
                "UPDATE business_plan SET status = ? WHERE id = ? AND status IN (" + inClause + ")",
                args);
    }

    public int updateVersionStatus(String planId, int version, String status) {
        return jdbc.update(
                "UPDATE business_plan_version SET status = ?,"
                        + " published_at = IF(? = 'published', NOW(6), published_at)"
                        + " WHERE plan_id = ? AND version = ?",
                status,
                status,
                planId,
                version);
    }

    public void insertLimits(String planVersionId, List<LimitRow> limits) {
        for (LimitRow limit : limits) {
            jdbc.update(
                    "INSERT INTO business_plan_version_limit (id, plan_version_id, limit_key, limit_value)"
                            + " VALUES (?, ?, ?, ?)",
                    limit.id(),
                    limit.planVersionId(),
                    limit.limitKey(),
                    limit.limitValue());
        }
    }

    public List<LimitRow> listLimits(String planVersionId) {
        return jdbc.query(
                "SELECT id, plan_version_id, limit_key, limit_value FROM business_plan_version_limit"
                        + " WHERE plan_version_id = ? ORDER BY limit_key",
                (rs, i) -> new LimitRow(rs.getString(1), rs.getString(2), rs.getString(3), rs.getBigDecimal(4)),
                planVersionId);
    }

    /** 当前 published trial 版本（发放依据；无则不发放——配置驱动）。 */
    public Optional<PlanVersionRow> findPublishedTrialVersion() {
        return jdbc.query(
                        "SELECT v.id, v.plan_id, v.version, v.price, v.currency, v.billing_cycle,"
                                + " v.credits_included, v.bonus_credits, v.validity_days, v.seat_count,"
                                + " v.status, v.published_at FROM business_plan_version v"
                                + " JOIN business_plan p ON p.id = v.plan_id"
                                + " WHERE p.audience = 'trial' AND p.status = 'published' AND v.status = 'published'"
                                + " ORDER BY v.published_at DESC LIMIT 1",
                        (rs, i) -> new PlanVersionRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getInt(3),
                                rs.getBigDecimal(4),
                                rs.getString(5),
                                rs.getString(6),
                                rs.getBigDecimal(7),
                                rs.getBigDecimal(8),
                                rs.getObject(9) == null ? null : rs.getInt(9),
                                rs.getObject(10) == null ? null : rs.getInt(10),
                                rs.getString(11),
                                rs.getTimestamp(12)))
                .stream()
                .findFirst();
    }
}
