package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * V29 清理 per-ktok 运行态定价快照：默认拒绝；授权后仅删无账务/调用记录关联的 open/closing 旧格式轮次；
 * 历史账务（usage_record）、调用记录（gateway_call_record）、已封账轮次（closed）与新格式快照不动；
 * 存在关联账务/调用记录时即使授权也中止报告，不触碰账务与调用记录。
 */
@Tag("it")
class PriceV29MigrationIT {

    private static final String OLD_KTOC_SNAPSHOT = "{\"models\":{\"deepseek/a\":{\"rate_version\":1,"
            + "\"coefficient\":\"1\",\"exchange_ratio\":\"1000\","
            + "\"input_uncached_credits_per_ktok\":\"1.7\",\"output_credits_per_ktok\":\"5.1\","
            + "\"cache_read_credits_per_ktok\":\"0.17\",\"cache_write_credits_per_ktok\":\"2.0\","
            + "\"thinking_output_credits_per_ktok\":null,\"min_charge_credits\":\"0.1\","
            + "\"provider_price\":{\"id\":\"pp-1\",\"rate_version\":1,\"currency\":\"USD\","
            + "\"price_unit\":\"每百万tokens\",\"input_uncached_state\":\"priced\","
            + "\"input_uncached_price\":\"1.7\",\"cache_read_state\":\"priced\",\"cache_read_price\":\"0.17\","
            + "\"cache_write_state\":\"priced\",\"cache_write_price\":\"2.0\","
            + "\"output_state\":\"priced\",\"output_price\":\"5.1\",\"thinking_output_price\":null},"
            + "\"tiers\":[],\"time_bands\":[]}}}";
    private static final String NEW_MTOK_SNAPSHOT = "{\"models\":{\"deepseek/a\":{\"rate_version\":1,"
            + "\"coefficient\":\"1\",\"exchange_ratio\":\"1000\","
            + "\"input_uncached_credits_per_mtok\":\"1700\",\"output_credits_per_mtok\":\"5100\","
            + "\"cache_read_credits_per_mtok\":\"170\",\"cache_write_credits_per_mtok\":\"2000\","
            + "\"thinking_output_credits_per_mtok\":null,\"min_charge_credits\":\"0.1\","
            + "\"provider_price\":{\"id\":\"pp-1\",\"rate_version\":1,\"currency\":\"USD\","
            + "\"price_unit\":\"每百万tokens\",\"input_uncached_state\":\"priced\","
            + "\"input_uncached_price\":\"1.7\",\"cache_read_state\":\"priced\",\"cache_read_price\":\"0.17\","
            + "\"cache_write_state\":\"priced\",\"cache_write_price\":\"2.0\","
            + "\"output_state\":\"priced\",\"output_price\":\"5.1\",\"thinking_output_price\":null},"
            + "\"tiers\":[],\"time_bands\":[]}}}";

    final JdbcTemplate jdbc = new JdbcTemplate(
            new DriverManagerDataSource(ItDatabase.dbUrl(), "uwork", "uwork"));

    @BeforeEach
    void setup() throws Exception {
        assertThat(ItDatabase.laneDbName()).matches("uwork_cloud_it|uwork_e2e_[a-z0-9_]+|uwork_poc_[a-z0-9_]+");
        ItDatabase.ensureDatabase();
        assertThat(jdbc.queryForObject("SELECT DATABASE()", String.class)).isEqualTo(ItDatabase.laneDbName());
        rebuildToV28(ItDatabase.dbUrl());
    }

    @Test
    void noLegacyRuntimeSnapshotMigratesWithoutAuthorization() {
        seedBatch("reply-new-open", "open", NEW_MTOK_SNAPSHOT);

        flyway(ItDatabase.dbUrl(), false).migrate();

        assertThat(batchCount("reply-new-open")).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM flyway_schema_history WHERE version = '29' AND success = 1", Integer.class))
                .isEqualTo(1);
    }

    @Test
    void ktokRuntimeSnapshotsRequireAuthorizationAndCleanupKeepsHistory() {
        seedBatch("reply-old-open", "open", OLD_KTOC_SNAPSHOT);
        seedBatch("reply-new-open", "open", NEW_MTOK_SNAPSHOT);
        jdbc.update("INSERT INTO business_settle_batch (reply_id, account_id, device_id, auth_session_id,"
                + " space_id, owner_type, owner_id, status, rate_version, rules_version, rules_snapshot,"
                + " pricing_snapshot, accrued_credits, settled_credits, platform_covered_credits,"
                + " finished_reason, opened_at, expires_at, last_activity_at, settled_at) VALUES"
                + " ('reply-old-closed','acct00000001','dev00000001','ses00000001','spc00000001',"
                + " 'account','acct00000001','closed',1,1,'{}',?,0,0,0,'completed',NOW(6),"
                + " NOW(6)+INTERVAL 1 HOUR, NOW(6), NOW(6))", OLD_KTOC_SNAPSHOT);
        seedHistoricalUsage("ur-old", "reply-hist", OLD_KTOC_SNAPSHOT);
        seedHistoricalCall("cal-old", "reply-hist2", OLD_KTOC_SNAPSHOT);

        assertThatThrownBy(() -> flyway(ItDatabase.dbUrl(), false).migrate())
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining("per_ktok_pricing_snapshot_cleanup_authorized");
        assertThat(batchCount("reply-old-open")).isEqualTo(1);

        flyway(ItDatabase.dbUrl(), true).repair();
        flyway(ItDatabase.dbUrl(), true).migrate();

        assertThat(batchCount("reply-old-open")).isZero();
        assertThat(batchCount("reply-new-open")).isEqualTo(1);
        assertThat(batchCount("reply-old-closed")).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_settle_batch WHERE reply_id = 'reply-old-closed'",
                String.class)).contains("input_uncached_credits_per_ktok");
        assertThat(jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_usage_record WHERE id = 'ur-old'", String.class))
                .contains("input_uncached_credits_per_ktok");
        assertThat(jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_gateway_call_record WHERE id = 'cal-old'", String.class))
                .contains("input_uncached_credits_per_ktok");
    }

    @Test
    void linkedKtokRuntimeSnapshotRefusesEvenWhenAuthorized() {
        seedBatch("reply-old-linked", "open", OLD_KTOC_SNAPSHOT);
        seedHistoricalUsage("ur-linked", "reply-old-linked", OLD_KTOC_SNAPSHOT);

        assertThatThrownBy(() -> flyway(ItDatabase.dbUrl(), true).migrate())
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining("关联账务或调用记录");
        assertThat(batchCount("reply-old-linked")).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE id = 'ur-linked'", Integer.class))
                .isEqualTo(1);
    }

    private void seedBatch(String replyId, String status, String snapshot) {
        jdbc.update("INSERT INTO business_settle_batch (reply_id, account_id, device_id, auth_session_id,"
                + " space_id, owner_type, owner_id, status, rate_version, rules_version, rules_snapshot,"
                + " pricing_snapshot, accrued_credits, settled_credits, platform_covered_credits,"
                + " opened_at, expires_at, last_activity_at) VALUES (?, 'acct00000001', 'dev00000001',"
                + " 'ses00000001', 'spc00000001', 'account', 'acct00000001', ?, 1, 1, '{}', ?, 0, 0, 0,"
                + " NOW(6), NOW(6)+INTERVAL 1 HOUR, NOW(6))", replyId, status, snapshot);
    }

    private void seedHistoricalUsage(String id, String replyId, String snapshot) {
        jdbc.update("INSERT INTO business_usage_record (id, reply_id, request_id, retry_seq, model_id, seq,"
                + " source, `precision`, is_billable, non_token_items, pricing_snapshot, charged_credits,"
                + " platform_covered_credits) VALUES (?, ?, ?, 0, 'deepseek/a', 1, 'model_call', 'measured',"
                + " 1, '[]', ?, 10, 0)", id, replyId, "req-" + id, snapshot);
    }

    private void seedHistoricalCall(String id, String replyId, String snapshot) {
        jdbc.update("INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                + " auth_session_id, owner_type, owner_id, channel_id, model_id, upstream_model_id, request_id,"
                + " request_digest, retry_seq, status, usage_precision, pricing_snapshot, is_billable)"
                + " VALUES (?, ?, 'acct00000001', 'dev00000001', 'ses00000001', 'account', 'acct00000001',"
                + " 'chn00000001', 'deepseek/a', 'a', ?, REPEAT('a', 64), 0, 'ended', 'measured', ?, 1)",
                id, replyId, "req-" + id, snapshot);
    }

    private int batchCount(String replyId) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = ?",
                Integer.class, replyId);
    }

    private void rebuildToV28(String url) throws Exception {
        try (Connection conn = DriverManager.getConnection(url, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP PROCEDURE IF EXISTS uwork_v29_require_per_ktok_cleanup_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v28_require_supported_price_unit");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v26_require_legacy_snapshot_cleanup_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v25_require_time_band_holiday_drop_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v24_require_price_legacy_reset_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v22_require_level_reset_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v20_require_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v20_clear_capabilities");
            st.execute("SET FOREIGN_KEY_CHECKS=0");
            List<String> views = new ArrayList<>();
            List<String> tables = new ArrayList<>();
            try (var rs = st.executeQuery("SELECT table_name, table_type FROM information_schema.tables"
                    + " WHERE table_schema = DATABASE()")) {
                while (rs.next()) {
                    (("VIEW".equals(rs.getString(2))) ? views : tables).add(rs.getString(1));
                }
            }
            for (String view : views) st.execute("DROP VIEW IF EXISTS `" + view + "`");
            for (String table : tables) st.execute("DROP TABLE IF EXISTS `" + table + "`");
            st.execute("SET FOREIGN_KEY_CHECKS=1");
        }
        Flyway.configure().dataSource(url, "uwork", "uwork").target("28")
                .placeholders(placeholders(false))
                .load().migrate();
    }

    private static Flyway flyway(String url, boolean cleanupAuthorized) {
        return Flyway.configure().dataSource(url, "uwork", "uwork").target("29")
                .placeholders(placeholders(cleanupAuthorized))
                .load();
    }

    private static Map<String, String> placeholders(boolean cleanupAuthorized) {
        return Map.of(
                "commercial_reset_authorized", "true",
                "model_level_reset_authorized", "true",
                "price_legacy_reset_authorized", "false",
                "price_time_band_holiday_drop_authorized", "false",
                "legacy_pricing_snapshot_cleanup_authorized", "false",
                "per_ktok_pricing_snapshot_cleanup_authorized", Boolean.toString(cleanupAuthorized),
                "concurrency_limit_drop_authorized", "false");
    }

    @AfterAll
    static void restore() throws Exception {
        try (Connection conn = DriverManager.getConnection(ItDatabase.dbUrl(), "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP PROCEDURE IF EXISTS uwork_v29_require_per_ktok_cleanup_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v28_require_supported_price_unit");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v26_require_legacy_snapshot_cleanup_authorized");
        }
        ItDatabase.reset();
    }
}
