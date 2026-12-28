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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * V24 存量价格清空与旧表/死表退役：空库无授权可迁；存在存量价格或死表数据且未授权时在任何数据改写前失败；
 * 授权后清空并 DROP 五张旧/死表，历史账单与账本记录、新价格四表均不受影响。
 */
@Tag("it")
class PriceV24MigrationIT {

    final JdbcTemplate jdbc = new JdbcTemplate(
            new DriverManagerDataSource(ItDatabase.dbUrl(), "uwork", "uwork"));

    @BeforeEach
    void setup() throws Exception {
        assertThat(ItDatabase.laneDbName()).matches("uwork_cloud_it|uwork_e2e_[a-z0-9_]+|uwork_poc_[a-z0-9_]+");
        rebuildToV23(ItDatabase.dbUrl());
    }

    @Test
    void emptyDatabaseRetiresLegacyAndDeadTablesWithoutAuthorization() {
        flyway(ItDatabase.dbUrl(), false).migrate();

        assertThat(tableExists("business_provider_price")).isFalse();
        assertThat(tableExists("business_model_price")).isFalse();
        assertThat(tableExists("business_model_time_band")).isFalse();
        assertThat(tableExists("business_discount_rule")).isFalse();
        assertThat(tableExists("business_exchange_rate")).isFalse();
        assertThat(newPriceTables()).containsExactlyInAnyOrder(
                "business_provider_price_version", "business_provider_price_tier",
                "business_provider_price_time_band", "business_model_price_version");
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM flyway_schema_history WHERE version='24' AND success=1", Integer.class))
                .isEqualTo(1);
    }

    @Test
    void legacyPriceRowsRequireAuthorizationAndFailBeforeAnyChange() {
        seedLegacyAndHistory();

        assertThatThrownBy(() -> flyway(ItDatabase.dbUrl(), false).migrate())
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining("price_legacy_reset_authorized");
        // 未授权：任何改写前失败，旧表与存量价格原样保留
        assertThat(tableExists("business_model_price")).isTrue();
        assertThat(tableExists("business_provider_price")).isTrue();
        assertThat(rowCount("business_model_price")).isEqualTo(1);
        assertThat(rowCount("business_provider_price")).isEqualTo(1);

        // 授权后（先修复失败迁移记录）：清空并退役五张旧/死表，历史账单/账本与新价格表不受影响
        flyway(ItDatabase.dbUrl(), true).repair();
        flyway(ItDatabase.dbUrl(), true).migrate();
        assertThat(tableExists("business_model_price")).isFalse();
        assertThat(tableExists("business_provider_price")).isFalse();
        assertThat(tableExists("business_model_time_band")).isFalse();
        assertThat(tableExists("business_discount_rule")).isFalse();
        assertThat(tableExists("business_exchange_rate")).isFalse();
        assertThat(jdbc.queryForObject(
                "SELECT pricing_snapshot FROM business_usage_record WHERE id='ur-1'", String.class))
                .contains("\"legacy\"").contains("true");
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key='lg-1'",
                Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_price_version", Integer.class)).isEqualTo(1);
    }

    @Test
    void deadTableRowsAlsoRequireAuthorization() {
        jdbc.update("INSERT INTO business_discount_rule (id, model_id, kind, discount_ratio, effective_from)"
                + " VALUES ('dr-1', 'deepseek/a', 'promo', 0.9, NOW(6))");

        assertThatThrownBy(() -> flyway(ItDatabase.dbUrl(), false).migrate())
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining("price_legacy_reset_authorized");
        assertThat(rowCount("business_discount_rule")).isEqualTo(1);
    }

    private void seedLegacyAndHistory() {
        jdbc.update("INSERT INTO business_provider_price (id,provider,model_id,currency,input_per_mtok,output_per_mtok,"
                + "cache_read_per_mtok,cache_write_per_mtok,source_url,effective_from) VALUES "
                + "('pp-1','deepseek','deepseek/a','CNY',1,2,0.1,1.2,'https://example.test',NOW(6))");
        jdbc.update("INSERT INTO business_model_price (id,model_id,provider,cache_in_prompt_tokens,rate_version,"
                + "input_credits_per_ktok,output_credits_per_ktok,cache_read_credits_per_ktok,"
                + "cache_write_credits_per_ktok,min_charge_credits,effective_from) VALUES "
                + "('mp-1','deepseek/a','deepseek',0,1,1,2,0.1,1.2,0.1,NOW(6))");
        jdbc.update("INSERT INTO business_provider_price_version (id,model_id,rate_version,currency,price_unit,"
                + "input_uncached_state,input_uncached_price,cache_read_state,cache_read_price,"
                + "cache_write_state,cache_write_price,output_state,output_price) VALUES "
                + "('ppv-1','deepseek/a',1,'CNY','每百万tokens','priced',1,'priced',0.1,'priced',1.2,'priced',2)");
        jdbc.update("INSERT INTO business_model_price_version (id,model_id,rate_version,coefficient,"
                + "exchange_ratio,input_uncached_credits_per_ktok,cache_read_credits_per_ktok,"
                + "cache_write_credits_per_ktok,output_credits_per_ktok,min_charge_credits,effective_from) VALUES "
                + "('mpv-1','deepseek/a',1,1,1,1,0.1,1.2,2,0.1,NOW(6))");
        jdbc.update("INSERT INTO business_usage_record (id,reply_id,request_id,retry_seq,model_id,seq,source,"
                + "`precision`,non_token_items,pricing_snapshot,charged_credits,platform_covered_credits) VALUES "
                + "('ur-1','r1','q1',0,'deepseek/a',1,'model_call','measured','[]','{\"legacy\":true}',10,0)");
        jdbc.update("INSERT INTO business_credit_ledger_entry (lot_id,owner_type,owner_id,entry_type,delta,balance_after,"
                + "ref_type,ref_id,rate_version,idempotency_key) VALUES "
                + "('lot1','account','acct00000001','consume',-10,90,'usage','ur-1',1,'lg-1')");
    }

    private void rebuildToV23(String url) throws Exception {
        try (Connection conn = DriverManager.getConnection(url, "uwork", "uwork");
                Statement st = conn.createStatement()) {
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
        Flyway.configure().dataSource(url, "uwork", "uwork").target("23")
                .placeholders(Map.of("commercial_reset_authorized", "true",
                        "model_level_reset_authorized", "true",
                        "price_legacy_reset_authorized", "false",
                        "price_time_band_holiday_drop_authorized", "false",
                        "legacy_pricing_snapshot_cleanup_authorized", "false",
                        "concurrency_limit_drop_authorized", "false"))
                .load().migrate();
    }

    private static Flyway flyway(String url, boolean authorized) {
        return Flyway.configure().dataSource(url, "uwork", "uwork").target("24")
                .placeholders(Map.of("commercial_reset_authorized", "true",
                        "model_level_reset_authorized", "true",
                        "price_legacy_reset_authorized", Boolean.toString(authorized),
                        "price_time_band_holiday_drop_authorized", "false",
                        "legacy_pricing_snapshot_cleanup_authorized", "false",
                        "concurrency_limit_drop_authorized", "false"))
                .load();
    }

    private List<String> newPriceTables() {
        return jdbc.queryForList("SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE()"
                + " AND table_name IN ('business_provider_price_version','business_provider_price_tier',"
                + "'business_provider_price_time_band','business_model_price_version')", String.class);
    }

    private boolean tableExists(String name) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
                + " AND table_name = ?", Integer.class, name) == 1;
    }

    private int rowCount(String table) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM `" + table + "`", Integer.class);
    }
}
