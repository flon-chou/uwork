package com.uwork.server.it;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;

/** IT 共享：当前套餐与不可变快照播种。 */
public final class ItPlans {

    private ItPlans() {}

    public static void clear(JdbcTemplate jdbc) {
        ItDatabase.clearCommercialData(jdbc);
    }

    public static void insertPlan(
            JdbcTemplate jdbc, String id, String audience, BigDecimal price, String cycle,
            BigDecimal credits, BigDecimal bonus, Integer validityDays, Integer seats,
            String status) {
        jdbc.update(
                "INSERT INTO business_plan (id, code, name, audience, status, price, currency,"
                        + " billing_cycle, credits_included, bonus_credits, validity_days, seat_count,"
                        + " config_version) VALUES (?, ?, ?, ?, ?, ?, 'CNY', ?, ?, ?, ?, ?, 1)",
                id, "it-" + id, "IT套餐-" + id, audience, status, price, cycle, credits, bonus,
                validityDays, seats);
    }

    public static String insertSnapshot(JdbcTemplate jdbc, String id, String planId) {
        jdbc.update(
                "INSERT INTO business_plan_snapshot (id, plan_id, code, config_version, name,"
                        + " audience, price, currency, billing_cycle, credits_included,"
                        + " bonus_credits, validity_days, seat_count) SELECT ?, id, code,"
                        + " config_version, name, audience, price, currency, billing_cycle,"
                        + " credits_included, bonus_credits, validity_days, seat_count"
                        + " FROM business_plan WHERE id = ?",
                id, planId);
        return id;
    }

    public static void insertSubscription(
            JdbcTemplate jdbc, String id, String ownerType, String ownerId, String snapshotId) {
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_snapshot_id,"
                        + " status, period_start, period_end, auto_renew) VALUES (?, ?, ?, ?,"
                        + " 'active', NOW(6), NOW(6) + INTERVAL 30 DAY, 0)",
                id, ownerType, ownerId, snapshotId);
    }

    public static String snapshotPlanId(
            JdbcTemplate jdbc, String ownerType, String ownerId, boolean activeOnly) {
        return jdbc.queryForList(
                "SELECT ps.plan_id FROM business_subscription s JOIN business_plan_snapshot ps"
                        + " ON ps.id = s.plan_snapshot_id WHERE s.owner_type = ? AND s.owner_id = ?"
                        + (activeOnly ? " AND s.status IN ('active','past_due')" : "")
                        + " ORDER BY s.period_end DESC LIMIT 1",
                String.class, ownerType, ownerId).get(0);
    }

    public static String snapshotPlanId(JdbcTemplate jdbc, String ownerType, String ownerId) {
        return snapshotPlanId(jdbc, ownerType, ownerId, true);
    }

    public static String snapshotId(JdbcTemplate jdbc, String ownerType, String ownerId) {
        return jdbc.queryForObject(
                "SELECT plan_snapshot_id FROM business_subscription WHERE owner_type = ?"
                        + " AND owner_id = ? AND status IN ('active','past_due') LIMIT 1",
                String.class, ownerType, ownerId);
    }

    public static int configVersion(JdbcTemplate jdbc, String planId) {
        Integer value = jdbc.queryForObject(
                "SELECT config_version FROM business_plan WHERE id = ?", Integer.class, planId);
        return value == null ? 1 : value;
    }

    public static String orderJson(String planId, int configVersion) {
        return "{\"plan_id\":\"" + planId + "\",\"config_version\":" + configVersion + "}";
    }

    public static Map<String, Object> snapshot(JdbcTemplate jdbc, String snapshotId) {
        return jdbc.queryForMap("SELECT * FROM business_plan_snapshot WHERE id = ?", snapshotId);
    }

    public static Timestamp periodEnd(JdbcTemplate jdbc, String subscriptionId) {
        return jdbc.queryForObject(
                "SELECT period_end FROM business_subscription WHERE id = ?", Timestamp.class,
                subscriptionId);
    }
}
