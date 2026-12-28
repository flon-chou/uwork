package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigDecimal;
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
 * V28 平台价单位改每百万 token 与用量画像：列改名并 ×1000、单位规范化、非受控单位中止、
 * system_usage_profile 种子行落库；原价数值与兑换比例不动。
 */
@Tag("it")
class PriceV28MigrationIT {

    final JdbcTemplate jdbc = new JdbcTemplate(
            new DriverManagerDataSource(ItDatabase.dbUrl(), "uwork", "uwork"));

    @BeforeEach
    void setup() throws Exception {
        assertThat(ItDatabase.laneDbName()).matches("uwork_cloud_it|uwork_e2e_[a-z0-9_]+|uwork_poc_[a-z0-9_]+");
        ItDatabase.ensureDatabase();
        assertThat(jdbc.queryForObject("SELECT DATABASE()", String.class)).isEqualTo(ItDatabase.laneDbName());
        rebuildToV27(ItDatabase.dbUrl());
    }

    @Test
    void renamesScalesColumnsNormalizesUnitAndSeedsUsageProfile() {
        seedProvider("pp0000000001", "deepseek/a", " 每百万tokens ", "1.7", "0.17", "2.0", "5.1", "9.5");
        seedLegacyModelPrice("mp0000000001", "deepseek/a");
        jdbc.update("INSERT INTO system_exchange_ratio (version, ratio, updated_by) VALUES (1, 1000, 'it')");

        flyway(ItDatabase.dbUrl()).migrate();

        Integer mtokColumns = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE()"
                        + " AND table_name = 'business_model_price_version'"
                        + " AND column_name LIKE '%\\_credits\\_per\\_mtok'", Integer.class);
        Integer ktokColumns = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE()"
                        + " AND table_name = 'business_model_price_version'"
                        + " AND column_name LIKE '%\\_credits\\_per\\_ktok'", Integer.class);
        assertThat(mtokColumns).isEqualTo(5);
        assertThat(ktokColumns).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT column_type FROM information_schema.columns WHERE table_schema = DATABASE()"
                        + " AND table_name = 'business_model_price_version'"
                        + " AND column_name = 'input_uncached_credits_per_mtok'", String.class))
                .isEqualTo("decimal(16,6)");

        Map<String, Object> price = jdbc.queryForMap(
                "SELECT coefficient, exchange_ratio, min_charge_credits,"
                        + " input_uncached_credits_per_mtok, cache_read_credits_per_mtok,"
                        + " cache_write_credits_per_mtok, output_credits_per_mtok,"
                        + " thinking_output_credits_per_mtok"
                        + " FROM business_model_price_version WHERE id = 'mp0000000001'");
        assertThat((BigDecimal) price.get("coefficient")).isEqualByComparingTo("1");
        assertThat((BigDecimal) price.get("exchange_ratio")).isEqualByComparingTo("1000");
        assertThat((BigDecimal) price.get("min_charge_credits")).isEqualByComparingTo("0.3");
        assertThat((BigDecimal) price.get("input_uncached_credits_per_mtok")).isEqualByComparingTo("1700");
        assertThat((BigDecimal) price.get("cache_read_credits_per_mtok")).isEqualByComparingTo("170");
        assertThat((BigDecimal) price.get("cache_write_credits_per_mtok")).isEqualByComparingTo("2000");
        assertThat((BigDecimal) price.get("output_credits_per_mtok")).isEqualByComparingTo("5100");
        assertThat((BigDecimal) price.get("thinking_output_credits_per_mtok")).isEqualByComparingTo("9500");

        Map<String, Object> provider = jdbc.queryForMap(
                "SELECT currency, price_unit, input_uncached_price, cache_read_price,"
                        + " cache_write_price, output_price, thinking_output_price"
                        + " FROM business_provider_price_version WHERE id = 'pp0000000001'");
        assertThat(provider.get("currency")).isEqualTo("USD");
        assertThat(provider.get("price_unit")).isEqualTo("每百万tokens");
        assertThat((BigDecimal) provider.get("input_uncached_price")).isEqualByComparingTo("1.7");
        assertThat((BigDecimal) provider.get("cache_read_price")).isEqualByComparingTo("0.17");
        assertThat((BigDecimal) provider.get("cache_write_price")).isEqualByComparingTo("2.0");
        assertThat((BigDecimal) provider.get("output_price")).isEqualByComparingTo("5.1");
        assertThat((BigDecimal) provider.get("thinking_output_price")).isEqualByComparingTo("9.5");

        Map<String, Object> profile = jdbc.queryForMap(
                "SELECT input_weight, output_weight, cache_read_weight, cache_write_weight, updated_by"
                        + " FROM system_usage_profile WHERE version = 1");
        assertThat((BigDecimal) profile.get("input_weight")).isEqualByComparingTo("0.600000");
        assertThat((BigDecimal) profile.get("output_weight")).isEqualByComparingTo("0.400000");
        assertThat((BigDecimal) profile.get("cache_read_weight")).isEqualByComparingTo("0");
        assertThat((BigDecimal) profile.get("cache_write_weight")).isEqualByComparingTo("0");
        assertThat(profile.get("updated_by")).isEqualTo("system-seed");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM system_usage_profile", Integer.class)).isEqualTo(1);

        assertThat(jdbc.queryForObject(
                "SELECT ratio FROM system_exchange_ratio WHERE version = 1", BigDecimal.class))
                .isEqualByComparingTo("1000");
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM flyway_schema_history WHERE version = '28' AND success = 1", Integer.class))
                .isEqualTo(1);
    }

    @Test
    void unsupportedPriceUnitAbortsMigration() {
        seedProvider("pp0000000002", "deepseek/b", "每千tokens", "1.7", "0.17", "2.0", "5.1", null);

        assertThatThrownBy(() -> flyway(ItDatabase.dbUrl()).migrate())
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining("V28 存在非每百万tokens");
    }

    private void seedProvider(String id, String modelId, String priceUnit,
            String input, String cacheRead, String cacheWrite, String output, String thinking) {
        jdbc.update("INSERT INTO business_provider_price_version (id, model_id, rate_version, currency,"
                        + " price_unit, input_uncached_state, input_uncached_price, cache_read_state,"
                        + " cache_read_price, cache_write_state, cache_write_price, output_state,"
                        + " output_price, thinking_output_price) VALUES (?, ?, 1, 'USD', ?, 'priced', ?,"
                        + " 'priced', ?, 'priced', ?, 'priced', ?, ?)",
                id, modelId, priceUnit, new BigDecimal(input), new BigDecimal(cacheRead),
                new BigDecimal(cacheWrite), new BigDecimal(output), decimalOrNull(thinking));
    }

    private void seedLegacyModelPrice(String id, String modelId) {
        jdbc.update("INSERT INTO business_model_price_version (id, model_id, rate_version, coefficient,"
                        + " exchange_ratio, input_uncached_credits_per_ktok, cache_read_credits_per_ktok,"
                        + " cache_write_credits_per_ktok, output_credits_per_ktok,"
                        + " thinking_output_credits_per_ktok, min_charge_credits, effective_from)"
                        + " VALUES (?, ?, 1, 1, 1000, 1.7, 0.17, 2.0, 5.1, 9.5, 0.3, '2026-01-01 00:00:00')",
                id, modelId);
    }

    private static BigDecimal decimalOrNull(String value) {
        return value == null ? null : new BigDecimal(value);
    }

    private void rebuildToV27(String url) throws Exception {
        try (Connection conn = DriverManager.getConnection(url, "uwork", "uwork");
                Statement st = conn.createStatement()) {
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
        Flyway.configure().dataSource(url, "uwork", "uwork").target("27")
                .placeholders(placeholders())
                .load().migrate();
    }

    private static Flyway flyway(String url) {
        return Flyway.configure().dataSource(url, "uwork", "uwork").target("28")
                .placeholders(placeholders())
                .load();
    }

    private static Map<String, String> placeholders() {
        return Map.of(
                "commercial_reset_authorized", "true",
                "model_level_reset_authorized", "true",
                "price_legacy_reset_authorized", "false",
                "price_time_band_holiday_drop_authorized", "false",
                "legacy_pricing_snapshot_cleanup_authorized", "false",
                "per_ktok_pricing_snapshot_cleanup_authorized", "false",
                "concurrency_limit_drop_authorized", "false");
    }

    @AfterAll
    static void restore() throws Exception {
        try (Connection conn = DriverManager.getConnection(ItDatabase.dbUrl(), "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP PROCEDURE IF EXISTS uwork_v28_require_supported_price_unit");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v29_require_per_ktok_cleanup_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v26_require_legacy_snapshot_cleanup_authorized");
        }
        ItDatabase.reset();
    }
}
