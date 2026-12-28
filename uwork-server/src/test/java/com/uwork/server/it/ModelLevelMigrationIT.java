package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.Map;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * V21 默认思考档收敛与守卫：升级前遗留自动值（medium、未登记的 off 等非平台档位值）视为未配置，
 * 未授权时在任何结构/数据改写前失败；授权后只置 NULL、其他列与历史表不变；新库无遗留值可直接迁移；
 * 两种排序规则（utf8mb4_0900_ai_ci 与 utf8mb4_unicode_ci）均成立。
 */
@Tag("it")
class ModelLevelMigrationIT {
    final JdbcTemplate jdbc = new JdbcTemplate(new DriverManagerDataSource(ItDatabase.dbUrl(), "uwork", "uwork"));

    @BeforeEach
    void setup() throws Exception {
        assertThat(ItDatabase.laneDbName()).matches("uwork_cloud_it|uwork_e2e_[a-z0-9_]+|uwork_poc_[a-z0-9_]+");
        rebuildToV20(ItDatabase.dbUrl(), ItDatabase.laneDbName());
    }

    @Test
    void noLegacyValueMigratesWithoutAuthorization() {
        jdbc.update("INSERT INTO business_model_overlay (model_id,is_available,default_level) VALUES ('kept-high',1,'high')");

        flyway(ItDatabase.dbUrl(), null, false).migrate();

        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='kept-high'",
                String.class)).isEqualTo("high");
        jdbc.update("INSERT INTO business_model_overlay (model_id,is_available,default_level) VALUES ('fresh-null',1,NULL)");
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='fresh-null'",
                String.class)).isNull();
        assertThat(snapshotColumns()).isEqualTo(2);
    }

    @Test
    void legacyValuesRequireAuthorizationAndRewriteOnlyLegacyOnAuthorizedRun() throws Exception {
        jdbc.update("INSERT INTO business_model_overlay (model_id,is_available,default_level,display_name)"
                + " VALUES ('legacy-medium',1,'medium','保留显示名')");
        jdbc.update("INSERT INTO business_model_overlay (model_id,is_available,default_level) VALUES ('legacy-off',0,'off')");
        jdbc.update("INSERT INTO business_model_overlay (model_id,is_available,default_level) VALUES ('kept-high',1,'high')");
        jdbc.update("INSERT INTO business_model_channel (id,name,provider,api_key_cipher,model_catalog)"
                + " VALUES ('keep-ch','保留渠道','deepseek',X'01','[{\"model_id\":\"deepseek/a\",\"upstream_model_id\":\"a\"}]')");
        String before = jdbc.queryForObject("SELECT CONCAT(model_catalog,'|',status) FROM business_model_channel WHERE id='keep-ch'",
                String.class);

        // 未授权：在任何结构或数据改写前失败（快照新表未创建，遗留值原样保留）
        assertThatThrownBy(() -> flyway(ItDatabase.dbUrl(), null, false).migrate())
                .hasMessageContaining("model_level_reset_authorized");
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='legacy-medium'",
                String.class)).isEqualTo("medium");
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='legacy-off'",
                String.class)).isEqualTo("off");
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='kept-high'",
                String.class)).isEqualTo("high");

        // 授权后（先修复失败迁移记录）：仅遗留自动值置 NULL，其他列、合法值与渠道表不变
        flyway(ItDatabase.dbUrl(), null, true).repair();
        flyway(ItDatabase.dbUrl(), null, true).migrate();
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='legacy-medium'",
                String.class)).isNull();
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='legacy-off'",
                String.class)).isNull();
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='kept-high'",
                String.class)).isEqualTo("high");
        assertThat(jdbc.queryForObject("SELECT CONCAT(is_available,'|',IFNULL(display_name,''))"
                + " FROM business_model_overlay WHERE model_id='legacy-medium'", String.class)).isEqualTo("1|保留显示名");
        assertThat(jdbc.queryForObject("SELECT CONCAT(model_catalog,'|',status) FROM business_model_channel WHERE id='keep-ch'",
                String.class)).isEqualTo(before);
        assertThat(snapshotColumns()).isEqualTo(2);
    }

    @Test
    void legacyRewriteHoldsUnderUnicodeCiCollation() throws Exception {
        // 仅在自己的白名单泳道库下创建临时库，绝不对 uwork_cloud_it 等非白名单库名执行 CREATE/DROP
        org.junit.jupiter.api.Assumptions.assumeTrue(
                ItDatabase.laneDbName().startsWith("uwork_e2e_")
                        || ItDatabase.laneDbName().startsWith("uwork_poc_"),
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
            rebuildToV20(url, tempDb);
            JdbcTemplate other = new JdbcTemplate(new DriverManagerDataSource(url, "uwork", "uwork"));
            other.update("INSERT INTO business_model_overlay (model_id,is_available,default_level) VALUES ('m',1,'medium')");
            other.update("INSERT INTO business_model_overlay (model_id,is_available,default_level) VALUES ('o',1,'off')");
            other.update("INSERT INTO business_model_overlay (model_id,is_available,default_level) VALUES ('h',1,'high')");

            assertThatThrownBy(() -> flyway(url, null, false).migrate())
                    .hasMessageContaining("model_level_reset_authorized");
            flyway(url, null, true).repair();
            flyway(url, null, true).migrate();

            assertThat(other.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='m'",
                    String.class)).isNull();
            assertThat(other.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='o'",
                    String.class)).isNull();
            assertThat(other.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='h'",
                    String.class)).isEqualTo("high");
            assertThat(other.queryForObject("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()"
                    + " AND TABLE_NAME='business_model_sync_snapshot' AND COLUMN_NAME='thinking_levels'",
                    Integer.class)).isEqualTo(1);
        } finally {
            try (Connection conn = DriverManager.getConnection(rootUrl, "uwork", "uwork");
                    Statement st = conn.createStatement()) {
                st.execute("DROP DATABASE IF EXISTS `" + tempDb + "`");
            }
        }
    }

    private void rebuildToV20(String url, String db) throws Exception {
        try (Connection conn = DriverManager.getConnection(
                        "jdbc:mysql://127.0.0.1:3306/?connectionTimeZone=UTC", "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("CREATE DATABASE IF NOT EXISTS `" + db + "` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci");
        }
        try (Connection conn = DriverManager.getConnection(url, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP PROCEDURE IF EXISTS uwork_v21_require_level_reset_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v20_require_authorized");
            st.execute("DROP PROCEDURE IF EXISTS uwork_v20_clear_capabilities");
            st.execute("SET FOREIGN_KEY_CHECKS=0");
            java.util.List<String> views = new java.util.ArrayList<>();
            java.util.List<String> tables = new java.util.ArrayList<>();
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
        flyway(url, "20", false).migrate();
    }

    private JdbcTemplate jdbc(String url) {
        return new JdbcTemplate(new DriverManagerDataSource(url, "uwork", "uwork"));
    }

    private static Flyway flyway(String url, String target, boolean authorized) {
        var configuration = Flyway.configure().dataSource(url, "uwork", "uwork")
                .placeholders(Map.of("commercial_reset_authorized", "true",
                        "model_level_reset_authorized", Boolean.toString(authorized),
                        "price_legacy_reset_authorized", "false",
                        "price_time_band_holiday_drop_authorized", "false",
                        "legacy_pricing_snapshot_cleanup_authorized", "false",
                        "per_ktok_pricing_snapshot_cleanup_authorized", "false",
                        "concurrency_limit_drop_authorized", "false"));
        if (target != null) configuration.target(target);
        return configuration.load();
    }

    private int snapshotColumns() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()"
                + " AND TABLE_NAME='business_model_sync_snapshot' AND COLUMN_NAME IN ('thinking_levels','default_level')",
                Integer.class);
    }

    @AfterAll
    static void restore() throws Exception {
        // 与临时库场景同一白名单口径：仅 uwork_e2e_*/uwork_poc_* 泳道库才清理 <lane>_uc，
        // 非白名单泳道（如 uwork_cloud_it）既不创建也不删除任何库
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
