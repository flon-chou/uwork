package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * V23 价格三层新表迁移：新库可迁、重复迁移幂等、四张新表使用独立表名，
 * 旧价格表（原名原结构原数据）与历史账务/账本完全不动、不删旧表与死表；两种排序规则均成立。
 */
@Tag("it")
class PriceModelV23MigrationIT {
    final JdbcTemplate jdbc = new JdbcTemplate(new DriverManagerDataSource(ItDatabase.dbUrl(), "uwork", "uwork"));

    @BeforeEach
    void setup() throws Exception {
        assertThat(ItDatabase.laneDbName()).matches("uwork_cloud_it|uwork_e2e_[a-z0-9_]+|uwork_poc_[a-z0-9_]+");
        rebuildToV22(ItDatabase.dbUrl());
    }

    @Test
    void newDatabaseMigratesToV23AndRerunIsIdempotent() {
        flyway(ItDatabase.dbUrl()).migrate();

        assertThat(newTables()).containsExactlyInAnyOrder(
                "business_provider_price_version", "business_provider_price_tier",
                "business_provider_price_time_band", "business_model_price_version");
        // 旧表保持原名原结构，未改名、未删除
        assertThat(tableExists("business_provider_price")).isTrue();
        assertThat(tableExists("business_model_price")).isTrue();
        assertThat(columnExists("business_provider_price", "input_per_mtok")).isTrue();
        assertThat(columnExists("business_model_price", "input_credits_per_ktok")).isTrue();
        assertThat(jdbc.queryForObject("SELECT MAX(CAST(version AS UNSIGNED)) FROM flyway_schema_history", Integer.class))
                .isEqualTo(23);
        assertThat(rowCount("business_provider_price_version")).isZero();
        assertThat(rowCount("business_model_price_version")).isZero();

        // 重复迁移：已应用版本校验一致，无新增变化
        flyway(ItDatabase.dbUrl()).migrate();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM flyway_schema_history WHERE version='23' AND success=1",
                Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM flyway_schema_history WHERE success=0", Integer.class)).isZero();
    }

    @Test
    void existingPriceAndHistoricalDataStayUntouched() {
        seedLegacyAndHistory();
        flyway(ItDatabase.dbUrl()).migrate();

        // 旧价格表保持原名，行与值完全一致（不改写、不改名、不删除）
        assertThat(jdbc.queryForMap("SELECT * FROM business_provider_price WHERE id='pp-1'"))
                .containsEntry("input_per_mtok", new java.math.BigDecimal("1.0000"))
                .containsEntry("provider", "deepseek");
        assertThat(jdbc.queryForMap("SELECT * FROM business_model_price WHERE id='mp-1'"))
                .containsEntry("provider", "deepseek")
                .containsEntry("input_credits_per_ktok", new java.math.BigDecimal("1.0000"));
        // 其他既有表与历史账务/账本原样
        assertThat(rowCount("business_provider_price")).isEqualTo(1);
        assertThat(rowCount("business_model_price")).isEqualTo(1);
        assertThat(new tools.jackson.databind.ObjectMapper().readTree(
                jdbc.queryForObject("SELECT pricing_snapshot FROM business_usage_record WHERE id='ur-1'", String.class))
                .path("legacy").asBoolean()).isTrue();
        assertThat(jdbc.queryForObject("SELECT delta FROM business_credit_ledger_entry WHERE idempotency_key='lg-1'",
                java.math.BigDecimal.class)).isEqualByComparingTo("-10.0000");
        assertThat(jdbc.queryForObject("SELECT display_name FROM business_model_overlay WHERE model_id='deepseek/a'",
                String.class)).isEqualTo("旧名");
        assertThat(tableExists("business_model_time_band")).isTrue();
        assertThat(tableExists("business_discount_rule")).isTrue();
        assertThat(tableExists("business_exchange_rate")).isTrue();
        assertThat(rowCount("business_provider_price_version")).isZero();

        // 新表维度三态约束：priced 必有价（含 0 真免费）、missing/declared_free 必须为空价
        jdbc.update("INSERT INTO business_provider_price_version (id,model_id,rate_version,currency,price_unit,"
                + "input_uncached_state,input_uncached_price,cache_read_state,cache_read_price,"
                + "cache_write_state,cache_write_price,output_state,output_price) VALUES "
                + "('pp-new','deepseek/a',2,'CNY','每百万tokens','priced',0,'missing',NULL,'declared_free',NULL,'priced',2)");
        assertThat(jdbc.queryForObject("SELECT input_uncached_price FROM business_provider_price_version WHERE id='pp-new'",
                java.math.BigDecimal.class)).isEqualByComparingTo("0");
        assertThatThrownBy(() -> jdbc.update("INSERT INTO business_provider_price_version (id,model_id,rate_version,currency,"
                + "price_unit,input_uncached_state,input_uncached_price,cache_read_state,cache_read_price,"
                + "cache_write_state,cache_write_price,output_state,output_price) VALUES "
                + "('pp-bad','deepseek/b',1,'CNY','每百万tokens','priced',NULL,'priced',1,'priced',1,'priced',1)"))
                .isInstanceOf(RuntimeException.class).hasMessageContaining("Check constraint");
        assertThatThrownBy(() -> jdbc.update("INSERT INTO business_provider_price_version (id,model_id,rate_version,currency,"
                + "price_unit,input_uncached_state,input_uncached_price,cache_read_state,cache_read_price,"
                + "cache_write_state,cache_write_price,output_state,output_price) VALUES "
                + "('pp-bad2','deepseek/c',1,'CNY','每百万tokens','bogus',1,'priced',1,'priced',1,'priced',1)"))
                .isInstanceOf(RuntimeException.class).hasMessageContaining("Check constraint");
    }

    @Test
    void migrationHoldsUnderUnicodeCiCollation() throws Exception {
        Assumptions.assumeTrue(
                ItDatabase.laneDbName().startsWith("uwork_e2e_") || ItDatabase.laneDbName().startsWith("uwork_poc_"),
                "仅 uwork_e2e_*/uwork_poc_* 泳道库执行临时排序规则库场景：" + ItDatabase.laneDbName());
        String tempDb = ItDatabase.laneDbName() + "_uc";
        String rootUrl = "jdbc:mysql://127.0.0.1:3306/?connectionTimeZone=UTC";
        String url = "jdbc:mysql://127.0.0.1:3306/" + tempDb + "?connectionTimeZone=UTC";
        try (Connection conn = DriverManager.getConnection(rootUrl, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP DATABASE IF EXISTS `" + tempDb + "`");
            st.execute("CREATE DATABASE `" + tempDb + "` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
        }
        try {
            rebuildToV22(url);
            JdbcTemplate other = new JdbcTemplate(new DriverManagerDataSource(url, "uwork", "uwork"));
            other.update("INSERT INTO business_model_overlay (model_id,is_available,display_name) VALUES ('m','1','名称')");
            other.update("INSERT INTO business_provider_price (id,provider,model_id,currency,input_per_mtok,output_per_mtok,"
                    + "effective_from) VALUES ('pp-1','deepseek','m','CNY',1,2,NOW(6))");
            flyway(url).migrate();
            assertThat(other.queryForObject("SELECT COUNT(*) FROM business_provider_price", Integer.class)).isEqualTo(1);
            assertThat(other.queryForObject("SELECT COUNT(*) FROM business_provider_price_version", Integer.class)).isZero();
            assertThat(other.queryForObject("SELECT display_name FROM business_model_overlay WHERE model_id='m'",
                    String.class)).isEqualTo("名称");
            assertThat(other.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
                    + " AND table_name IN ('business_provider_price_version','business_provider_price_tier',"
                + "'business_provider_price_time_band','business_model_price_version')",
                    Integer.class)).isEqualTo(4);
        } finally {
            try (Connection conn = DriverManager.getConnection(rootUrl, "uwork", "uwork");
                    Statement st = conn.createStatement()) {
                st.execute("DROP DATABASE IF EXISTS `" + tempDb + "`");
            }
        }
    }

    private void seedLegacyAndHistory() {
        jdbc.update("INSERT INTO business_provider_price (id,provider,model_id,currency,input_per_mtok,output_per_mtok,"
                + "cache_read_per_mtok,cache_write_per_mtok,source_url,effective_from) VALUES "
                + "('pp-1','deepseek','deepseek/a','CNY',1,2,0.1,1.2,'https://example.test',NOW(6))");
        jdbc.update("INSERT INTO business_model_price (id,model_id,provider,cache_in_prompt_tokens,rate_version,"
                + "input_credits_per_ktok,output_credits_per_ktok,cache_read_credits_per_ktok,"
                + "cache_write_credits_per_ktok,min_charge_credits,effective_from) VALUES "
                + "('mp-1','deepseek/a','deepseek',0,1,1,2,0.1,1.2,0.1,NOW(6))");
        jdbc.update("INSERT INTO business_model_overlay (model_id,is_available,display_name) VALUES ('deepseek/a',1,'旧名')");
        jdbc.update("INSERT INTO business_usage_record (id,reply_id,request_id,retry_seq,model_id,seq,source,"
                + "`precision`,non_token_items,pricing_snapshot,charged_credits,platform_covered_credits) VALUES "
                + "('ur-1','r1','q1',0,'deepseek/a',1,'model_call','measured','[]','{\"legacy\":true}',10,0)");
        jdbc.update("INSERT INTO business_credit_ledger_entry (lot_id,owner_type,owner_id,entry_type,delta,balance_after,"
                + "ref_type,ref_id,rate_version,idempotency_key) VALUES "
                + "('lot1','account','acct00000001','consume',-10,90,'usage','ur-1',1,'lg-1')");
    }

    private void rebuildToV22(String url) throws Exception {
        try (Connection conn = DriverManager.getConnection(url, "uwork", "uwork");
                Statement st = conn.createStatement()) {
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
        Flyway.configure().dataSource(url, "uwork", "uwork").target("22")
                .placeholders(Map.of("commercial_reset_authorized", "true",
                        "model_level_reset_authorized", "true",
                        "price_legacy_reset_authorized", "false",
                        "price_time_band_holiday_drop_authorized", "false",
                        "legacy_pricing_snapshot_cleanup_authorized", "false",
                        "concurrency_limit_drop_authorized", "false"))
                .load().migrate();
    }

    private static Flyway flyway(String url) {
        return Flyway.configure().dataSource(url, "uwork", "uwork").target("23")
                .placeholders(Map.of("commercial_reset_authorized", "true",
                        "model_level_reset_authorized", "true",
                        "price_legacy_reset_authorized", "false",
                        "price_time_band_holiday_drop_authorized", "false",
                        "legacy_pricing_snapshot_cleanup_authorized", "false",
                        "concurrency_limit_drop_authorized", "false"))
                .load();
    }

    private List<String> newTables() {
        return jdbc.queryForList("SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE()"
                + " AND table_name IN ('business_provider_price_version','business_provider_price_tier',"
                + "'business_provider_price_time_band','business_model_price_version')", String.class);
    }

    private boolean columnExists(String table, String column) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()"
                + " AND TABLE_NAME=? AND COLUMN_NAME=?", Integer.class, table, column) == 1;
    }

    private boolean tableExists(String name) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
                + " AND table_name = ?", Integer.class, name) == 1;
    }

    private int rowCount(String table) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM `" + table + "`", Integer.class);
    }

    @AfterAll
    static void restore() throws Exception {
        String lane = ItDatabase.laneDbName();
        if (lane.startsWith("uwork_e2e_") || lane.startsWith("uwork_poc_")) {
            try (var c = DriverManager.getConnection(
                    "jdbc:mysql://127.0.0.1:3306/?connectionTimeZone=UTC", "uwork", "uwork");
                    var s = c.createStatement()) {
                s.execute("DROP DATABASE IF EXISTS `" + lane + "_uc`");
            }
        }
        ItDatabase.reset();
    }
}
