package com.uwork.server.commerce.plan.dao;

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

    public record PlanRow(
            String id,
            String code,
            String name,
            String audience,
            String status,
            BigDecimal price,
            String currency,
            String billingCycle,
            BigDecimal creditsIncluded,
            BigDecimal bonusCredits,
            Integer validityDays,
            Integer seatCount,
            int configVersion,
            Timestamp createdAt,
            Timestamp updatedAt) {}

    public record PlanSnapshotRow(
            String id,
            String planId,
            String code,
            int configVersion,
            String name,
            String audience,
            BigDecimal price,
            String currency,
            String billingCycle,
            BigDecimal creditsIncluded,
            BigDecimal bonusCredits,
            Integer validityDays,
            Integer seatCount,
            Timestamp createdAt) {}

    private static final RowMapper<PlanRow> PLAN_MAPPER = PlanRepository::mapPlan;
    private static final RowMapper<PlanSnapshotRow> SNAPSHOT_MAPPER = PlanRepository::mapSnapshot;

    private final JdbcTemplate jdbc;

    public PlanRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insertPlan(PlanRow row) {
        jdbc.update(
                "INSERT INTO business_plan (id, code, name, audience, status, price, currency,"
                        + " billing_cycle, credits_included, bonus_credits, validity_days, seat_count,"
                        + " config_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row.id(),
                row.code(),
                row.name(),
                row.audience(),
                row.status(),
                row.price(),
                row.currency(),
                row.billingCycle(),
                row.creditsIncluded(),
                row.bonusCredits(),
                row.validityDays(),
                row.seatCount(),
                row.configVersion());
    }

    public List<PlanRow> listPlans(String audience) {
        return jdbc.query(
                "SELECT id, code, name, audience, status, price, currency, billing_cycle,"
                        + " credits_included, bonus_credits, validity_days, seat_count, config_version,"
                        + " created_at, updated_at FROM business_plan"
                        + (audience == null || audience.isBlank() ? "" : " WHERE audience = ?")
                        + " ORDER BY code",
                PLAN_MAPPER,
                audience == null || audience.isBlank() ? new Object[0] : new Object[] {audience});
    }

    public Optional<PlanRow> findPlan(String planId) {
        return jdbc.query(
                        "SELECT id, code, name, audience, status, price, currency, billing_cycle,"
                                + " credits_included, bonus_credits, validity_days, seat_count,"
                                + " config_version, created_at, updated_at FROM business_plan WHERE id = ?",
                        PLAN_MAPPER,
                        planId)
                .stream()
                .findFirst();
    }

    public Optional<PlanRow> lockById(String planId) {
        return jdbc.query(
                        "SELECT id, code, name, audience, status, price, currency, billing_cycle,"
                                + " credits_included, bonus_credits, validity_days, seat_count,"
                                + " config_version, created_at, updated_at FROM business_plan"
                                + " WHERE id = ? FOR UPDATE",
                        PLAN_MAPPER,
                        planId)
                .stream()
                .findFirst();
    }

    public int update(PlanRow row) {
        return jdbc.update(
                "UPDATE business_plan SET name = ?, audience = ?, status = ?, price = ?, currency = ?,"
                        + " billing_cycle = ?, credits_included = ?, bonus_credits = ?, validity_days = ?,"
                        + " seat_count = ?, config_version = config_version + 1"
                        + " WHERE id = ? AND config_version = ?",
                row.name(),
                row.audience(),
                row.status(),
                row.price(),
                row.currency(),
                row.billingCycle(),
                row.creditsIncluded(),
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

    public Optional<PlanRow> findActiveTrial() {
        return jdbc.query(
                        "SELECT id, code, name, audience, status, price, currency, billing_cycle,"
                                + " credits_included, bonus_credits, validity_days, seat_count,"
                                + " config_version, created_at, updated_at FROM business_plan"
                                + " WHERE audience = 'trial' AND status = 'active' LIMIT 1",
                        PLAN_MAPPER)
                .stream()
                .findFirst();
    }

    public PlanSnapshotRow insertSnapshot(String snapshotId, PlanRow plan) {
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

    public Optional<PlanSnapshotRow> findSnapshot(String snapshotId) {
        return jdbc.query(
                        "SELECT id, plan_id, code, config_version, name, audience, price, currency,"
                                + " billing_cycle, credits_included, bonus_credits, validity_days,"
                                + " seat_count, created_at FROM business_plan_snapshot WHERE id = ?",
                        SNAPSHOT_MAPPER,
                        snapshotId)
                .stream()
                .findFirst();
    }

    private static PlanRow mapPlan(ResultSet rs, int rowNum) throws SQLException {
        return new PlanRow(
                rs.getString("id"),
                rs.getString("code"),
                rs.getString("name"),
                rs.getString("audience"),
                rs.getString("status"),
                rs.getBigDecimal("price"),
                rs.getString("currency"),
                rs.getString("billing_cycle"),
                rs.getBigDecimal("credits_included"),
                rs.getBigDecimal("bonus_credits"),
                nullableInt(rs, "validity_days"),
                nullableInt(rs, "seat_count"),
                rs.getInt("config_version"),
                rs.getTimestamp("created_at"),
                rs.getTimestamp("updated_at"));
    }

    private static PlanSnapshotRow mapSnapshot(ResultSet rs, int rowNum) throws SQLException {
        return new PlanSnapshotRow(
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
