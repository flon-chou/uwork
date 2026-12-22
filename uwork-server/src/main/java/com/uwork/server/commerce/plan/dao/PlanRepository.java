package com.uwork.server.commerce.plan.dao;

import com.uwork.server.commerce.plan.model.PlanSnapshotDO;
import com.uwork.server.commerce.plan.model.PlanDO;
import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/** business_plan 当前商品配置与 business_plan_snapshot 只写快照。 */
@Repository
public class PlanRepository {



    private static final RowMapper<PlanDO> PLAN_MAPPER = PlanRepository::mapPlan;
    private static final RowMapper<PlanSnapshotDO> SNAPSHOT_MAPPER = PlanRepository::mapSnapshot;

    private final JdbcTemplate jdbc;

    public PlanRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insertPlan(PlanDO row) {
        jdbc.update(
                "INSERT INTO business_plan (id, code, name, audience, status, price, currency,"
                        + " billing_cycle, credits_included, credits_source, bonus_credits, validity_days,"
                        + " seat_count, config_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row.id(),
                row.code(),
                row.name(),
                row.audience(),
                row.status(),
                row.price(),
                row.currency(),
                row.billingCycle(),
                row.creditsIncluded(),
                row.creditsSource(),
                row.bonusCredits(),
                row.validityDays(),
                row.seatCount(),
                row.configVersion());
    }

    public List<PlanDO> listPlans(String audience) {
        return jdbc.query(
                "SELECT id, code, name, audience, status, price, currency, billing_cycle,"
                        + " credits_included, credits_source, bonus_credits, validity_days, seat_count,"
                        + " config_version, created_at, updated_at FROM business_plan"
                        + (audience == null || audience.isBlank() ? "" : " WHERE audience = ?")
                        + " ORDER BY code",
                PLAN_MAPPER,
                audience == null || audience.isBlank() ? new Object[0] : new Object[] {audience});
    }

    public Optional<PlanDO> findPlan(String planId) {
        return jdbc.query(
                        "SELECT id, code, name, audience, status, price, currency, billing_cycle,"
                                + " credits_included, credits_source, bonus_credits, validity_days, seat_count,"
                                + " config_version, created_at, updated_at FROM business_plan WHERE id = ?",
                        PLAN_MAPPER,
                        planId)
                .stream()
                .findFirst();
    }

    public Optional<PlanDO> lockById(String planId) {
        return jdbc.query(
                        "SELECT id, code, name, audience, status, price, currency, billing_cycle,"
                                + " credits_included, credits_source, bonus_credits, validity_days, seat_count,"
                                + " config_version, created_at, updated_at FROM business_plan"
                                + " WHERE id = ? FOR UPDATE",
                        PLAN_MAPPER,
                        planId)
                .stream()
                .findFirst();
    }

    public int update(PlanDO row) {
        return jdbc.update(
                "UPDATE business_plan SET name = ?, audience = ?, status = ?, price = ?, currency = ?,"
                        + " billing_cycle = ?, credits_included = ?, credits_source = ?, bonus_credits = ?,"
                        + " validity_days = ?, seat_count = ?, config_version = config_version + 1"
                        + " WHERE id = ? AND config_version = ?",
                row.name(),
                row.audience(),
                row.status(),
                row.price(),
                row.currency(),
                row.billingCycle(),
                row.creditsIncluded(),
                row.creditsSource(),
                row.bonusCredits(),
                row.validityDays(),
                row.seatCount(),
                row.id(),
                row.configVersion());
    }

    public boolean hasCommercialReferences(String planId) {
        Boolean referenced = jdbc.queryForObject(
                "SELECT (EXISTS (SELECT 1 FROM business_order o"
                        + " JOIN business_plan_snapshot ps ON ps.id = o.plan_snapshot_id"
                        + " WHERE ps.plan_id = ?) OR EXISTS (SELECT 1 FROM business_subscription s"
                        + " JOIN business_plan_snapshot ps ON ps.id = s.plan_snapshot_id"
                        + " WHERE ps.plan_id = ?))",
                Boolean.class,
                planId,
                planId);
        return Boolean.TRUE.equals(referenced);
    }

    /** 非体验套餐按积分来源计数（比例变更影响面与重估报告）。 */
    public int countNonTrialPlansByCreditsSource(String creditsSource) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_plan WHERE audience <> 'trial' AND credits_source = ?",
                Integer.class,
                creditsSource);
        return count == null ? 0 : count;
    }

    /** 比例变更重算全部派生态非体验套餐包含积分并递增 config_version；返回重算套餐数。 */
    public int rederiveDerivedPlans(BigDecimal ratio) {
        return jdbc.update(
                "UPDATE business_plan SET credits_included = ROUND(price * ?, 4),"
                        + " config_version = config_version + 1"
                        + " WHERE audience <> 'trial' AND credits_source = 'derived'",
                ratio);
    }

    public Optional<PlanDO> findActiveTrial() {
        return jdbc.query(
                        "SELECT id, code, name, audience, status, price, currency, billing_cycle,"
                                + " credits_included, credits_source, bonus_credits, validity_days, seat_count,"
                                + " config_version, created_at, updated_at FROM business_plan"
                                + " WHERE audience = 'trial' AND status = 'active' LIMIT 1",
                        PLAN_MAPPER)
                .stream()
                .findFirst();
    }

    public PlanSnapshotDO insertSnapshot(String snapshotId, PlanDO plan) {
        jdbc.update(
                "INSERT INTO business_plan_snapshot (id, plan_id, code, config_version, name, audience,"
                        + " price, currency, billing_cycle, credits_included, bonus_credits, validity_days,"
                        + " seat_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                snapshotId,
                plan.id(),
                plan.code(),
                plan.configVersion(),
                plan.name(),
                plan.audience(),
                plan.price(),
                plan.currency(),
                plan.billingCycle(),
                plan.creditsIncluded(),
                plan.bonusCredits(),
                plan.validityDays(),
                plan.seatCount());
        return jdbc.query(
                        "SELECT id, plan_id, code, config_version, name, audience, price, currency,"
                                + " billing_cycle, credits_included, bonus_credits, validity_days,"
                                + " seat_count, created_at FROM business_plan_snapshot WHERE id = ?",
                        SNAPSHOT_MAPPER,
                        snapshotId)
                .stream()
                .findFirst()
                .orElseThrow(() -> new IllegalStateException("套餐快照写入后未回读： " + snapshotId));
    }

    public Optional<PlanSnapshotDO> findSnapshot(String snapshotId) {
        return jdbc.query(
                        "SELECT id, plan_id, code, config_version, name, audience, price, currency,"
                                + " billing_cycle, credits_included, bonus_credits, validity_days,"
                                + " seat_count, created_at FROM business_plan_snapshot WHERE id = ?",
                        SNAPSHOT_MAPPER,
                        snapshotId)
                .stream()
                .findFirst();
    }

    private static PlanDO mapPlan(ResultSet rs, int rowNum) throws SQLException {
        return new PlanDO(
                rs.getString("id"),
                rs.getString("code"),
                rs.getString("name"),
                rs.getString("audience"),
                rs.getString("status"),
                rs.getBigDecimal("price"),
                rs.getString("currency"),
                rs.getString("billing_cycle"),
                rs.getBigDecimal("credits_included"),
                rs.getString("credits_source"),
                rs.getBigDecimal("bonus_credits"),
                nullableInt(rs, "validity_days"),
                nullableInt(rs, "seat_count"),
                rs.getInt("config_version"),
                rs.getTimestamp("created_at"),
                rs.getTimestamp("updated_at"));
    }

    private static PlanSnapshotDO mapSnapshot(ResultSet rs, int rowNum) throws SQLException {
        return new PlanSnapshotDO(
                rs.getString("id"),
                rs.getString("plan_id"),
                rs.getString("code"),
                rs.getInt("config_version"),
                rs.getString("name"),
                rs.getString("audience"),
                rs.getBigDecimal("price"),
                rs.getString("currency"),
                rs.getString("billing_cycle"),
                rs.getBigDecimal("credits_included"),
                rs.getBigDecimal("bonus_credits"),
                nullableInt(rs, "validity_days"),
                nullableInt(rs, "seat_count"),
                rs.getTimestamp("created_at"));
    }

    private static Integer nullableInt(ResultSet rs, String column) throws SQLException {
        int value = rs.getInt(column);
        return rs.wasNull() ? null : value;
    }
}
