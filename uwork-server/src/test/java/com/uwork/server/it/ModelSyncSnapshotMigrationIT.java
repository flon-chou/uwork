package com.uwork.server.it;

import static org.assertj.core.api.Assertions.*;
import java.util.Map;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import tools.jackson.databind.ObjectMapper;

@Tag("it")
class ModelSyncSnapshotMigrationIT {
    final JdbcTemplate jdbc = new JdbcTemplate(new DriverManagerDataSource(ItDatabase.dbUrl(), "uwork", "uwork"));

    @BeforeEach
    void setup() throws Exception {
        // 统一测试库白名单（AGENTS 红线）：本类会清空并重放迁移链，库名不在白名单内即拒绝执行
        assertThat(ItDatabase.laneDbName()).matches("uwork_cloud_it|uwork_e2e_[a-z0-9_]+|uwork_poc_[a-z0-9_]+");
        ItDatabase.ensureDatabase();
        assertThat(jdbc.queryForObject("SELECT DATABASE()", String.class)).isEqualTo(ItDatabase.laneDbName());
        jdbc.execute("DROP PROCEDURE IF EXISTS uwork_v20_clear_capabilities");
        ItDatabase.dropAllTables();
        Flyway.configure().dataSource(ItDatabase.dbUrl(), "uwork", "uwork").target("19")
                .placeholders(Map.of("commercial_reset_authorized", "true", "model_level_reset_authorized", "true", "price_legacy_reset_authorized", "false",
                        "price_time_band_holiday_drop_authorized", "false",
                        "legacy_pricing_snapshot_cleanup_authorized", "false",
                        "concurrency_limit_drop_authorized", "false")).load().migrate();
    }

    @Test
    void clearsOnlyOldCapabilitiesPreservingEntryOrderAndOtherFields() {
        jdbc.update("INSERT INTO business_model_channel (id,name,provider,api_key_cipher,model_catalog) VALUES"
                + " ('migrate','fixture','dashscope',X'01',?)",
                "[{\"model_id\":\"dashscope/a\",\"upstream_model_id\":\"a\",\"capabilities\":[\"multimodal\"],\"extra\":42},"
                + "{\"model_id\":\"dashscope/b\",\"upstream_model_id\":\"b\",\"capabilities\":[\"speech\"]}]");
        Flyway.configure().dataSource(ItDatabase.dbUrl(), "uwork", "uwork")
                .placeholders(Map.of("commercial_reset_authorized", "true", "model_level_reset_authorized", "true", "price_legacy_reset_authorized", "false",
                        "price_time_band_holiday_drop_authorized", "false",
                        "legacy_pricing_snapshot_cleanup_authorized", "false",
                        "per_ktok_pricing_snapshot_cleanup_authorized", "false",
                        "concurrency_limit_drop_authorized", "false")).load().migrate();
        var catalog = new ObjectMapper().readTree(jdbc.queryForObject(
                "SELECT model_catalog FROM business_model_channel WHERE id='migrate'", String.class));
        assertThat(catalog.get(0).has("capabilities")).isFalse();
        assertThat(catalog.get(0).path("extra").asInt()).isEqualTo(42);
        assertThat(catalog.get(0).path("model_id").asText()).isEqualTo("dashscope/a");
        assertThat(catalog.get(1).path("model_id").asText()).isEqualTo("dashscope/b");
        jdbc.update("INSERT INTO business_model_sync_snapshot (model_id,upstream_model_id,request_modality,response_modality,"
                + "features,prices_raw,synced_at) VALUES ('dashscope/a','a','[]','[]','[]','[]',CURRENT_TIMESTAMP(6))");
        assertThat(jdbc.queryForObject("SELECT operator_overrides FROM business_model_sync_snapshot", String.class)).isEqualTo("{}");
        assertThat(jdbc.queryForObject("SELECT capabilities_norm FROM business_model_sync_snapshot", String.class)).isNull();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
                + " AND table_name IN ('business_model_sync_snapshot','business_model_sync_diff')", Integer.class)).isEqualTo(2);
    }

    @AfterAll
    static void restore() throws Exception {
        try (var c = java.sql.DriverManager.getConnection(ItDatabase.dbUrl(), "uwork", "uwork"); var s = c.createStatement()) {
            s.execute("DROP PROCEDURE IF EXISTS uwork_v20_clear_capabilities");
        }
        ItDatabase.reset();
    }
}
