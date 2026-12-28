package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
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
 * V25 移除忙闲时段 holiday_as_idle 列：空库无授权可迁；已有时段行且未授权时在任何改写前失败；
 * 授权删列后保留时段行与其它列。
 */
@Tag("it")
class PriceV25MigrationIT {

    final JdbcTemplate jdbc = new JdbcTemplate(
            new DriverManagerDataSource(ItDatabase.dbUrl(), "uwork", "uwork"));

    @BeforeEach
    void setup() throws Exception {
        assertThat(ItDatabase.laneDbName()).matches("uwork_cloud_it|uwork_e2e_[a-z0-9_]+|uwork_poc_[a-z0-9_]+");
        ItDatabase.ensureDatabase();
        assertThat(jdbc.queryForObject("SELECT DATABASE()", String.class)).isEqualTo(ItDatabase.laneDbName());
        rebuildToV24(ItDatabase.dbUrl());
    }

    @Test
    void emptyTimeBandTableDropsHolidayColumnWithoutAuthorization() {
        flyway(ItDatabase.dbUrl(), false).migrate();

        assertThat(columnExists("business_provider_price_time_band", "holiday_as_idle")).isFalse();
        assertThat(tableExists("business_provider_price_time_band")).isTrue();
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM flyway_schema_history WHERE version='25' AND success=1", Integer.class))
                .isEqualTo(1);
    }

    @Test
    void timeBandRowsRequireAuthorizationAndRowsStayAfterDrop() {
        jdbc.update("INSERT INTO business_provider_price_time_band (id, model_id, rate_version, band_name,"
                + " band_start, band_end, weekdays, input_uncached_price, cache_read_price, cache_write_price,"
                + " output_price) VALUES ('band-1', 'deepseek/a', 1, 'idle', '22:00:00', '06:00:00', '[]',"
                + " 1.5, 1, 1, 3)");

        assertThatThrownBy(() -> flyway(ItDatabase.dbUrl(), false).migrate())
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining("price_time_band_holiday_drop_authorized");
        assertThat(columnExists("business_provider_price_time_band", "holiday_as_idle")).isTrue();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_provider_price_time_band", Integer.class))
                .isEqualTo(1);

        flyway(ItDatabase.dbUrl(), true).repair();
        flyway(ItDatabase.dbUrl(), true).migrate();
        assertThat(columnExists("business_provider_price_time_band", "holiday_as_idle")).isFalse();
        var row = jdbc.queryForMap(
                "SELECT band_name, band_start, input_uncached_price FROM business_provider_price_time_band"
                        + " WHERE id = 'band-1'");
        assertThat(row.get("band_name")).isEqualTo("idle");
        assertThat(row.get("band_start").toString()).startsWith("22:00");
        assertThat(row.get("input_uncached_price").toString()).startsWith("1.5");
    }

    private void rebuildToV24(String url) throws Exception {
        try (Connection conn = DriverManager.getConnection(url, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP PROCEDURE IF EXISTS uwork_v26_require_legacy_snapshot_cleanup_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v25_require_time_band_holiday_drop_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v24_require_price_legacy_reset_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v22_require_level_reset_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v20_require_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v20_clear_capabilities");
            st.execute("SET FOREIGN_KEY_CHECKS=0");
            List<String> views = new java.util.ArrayList<>();
            List<String> tables = new java.util.ArrayList<>();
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
        Flyway.configure().dataSource(url, "uwork", "uwork").target("24")
                .placeholders(placeholders(false, false, false))
                .load().migrate();
    }

    private static Flyway flyway(String url, boolean authorized) {
        return Flyway.configure().dataSource(url, "uwork", "uwork").target("25")
                .placeholders(placeholders(authorized, false, false))
                .load();
    }

    private static Map<String, String> placeholders(
            boolean holidayDrop, boolean legacySnapshotCleanup, boolean priceLegacyReset) {
        return Map.of(
                "commercial_reset_authorized", "true",
                "model_level_reset_authorized", "true",
                "price_legacy_reset_authorized", Boolean.toString(priceLegacyReset),
                "price_time_band_holiday_drop_authorized", Boolean.toString(holidayDrop),
                "legacy_pricing_snapshot_cleanup_authorized", Boolean.toString(legacySnapshotCleanup),
                "concurrency_limit_drop_authorized", "false");
    }

    private boolean columnExists(String table, String column) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()"
                + " AND TABLE_NAME=? AND COLUMN_NAME=?", Integer.class, table, column) == 1;
    }

    private boolean tableExists(String name) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
                + " AND table_name = ?", Integer.class, name) == 1;
    }

    @AfterAll
    static void restore() throws Exception {
        try (Connection conn = DriverManager.getConnection(ItDatabase.dbUrl(), "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP PROCEDURE IF EXISTS uwork_v26_require_legacy_snapshot_cleanup_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v25_require_time_band_holiday_drop_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v24_require_price_legacy_reset_authorized");
        }
        ItDatabase.reset();
    }
}
