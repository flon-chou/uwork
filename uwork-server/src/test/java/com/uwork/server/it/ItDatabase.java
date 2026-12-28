package com.uwork.server.it;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.flywaydb.core.Flyway;

/**
 * IT 真库设施：表级重建 uwork_cloud_it（CREATE IF NOT EXISTS＋FK 关闭逐表 DROP＋Flyway 迁移链重放，
 * GUARDRAIL-10，ADR-022 直调真库）。不再 DROP DATABASE：库目录删除与 InnoDB 异步回收存在
 * 孤儿目录竞态（errno 3678，verify §7 登记风险、2026-11-21 审计 P1-1 实测复发）；表级 DROP
 * 语义等同空库重建且不触发库目录删除路径。短退避重试覆盖全序列（含瞬时链路中断）。
 *
 * 结构真源＝Flyway 迁移链（classpath:db/migration，软件设计 §2.7.1）：逐表 DROP 连同
 * flyway_schema_history 一并清掉后重放迁移，等同净库；与服务启动自动迁移同源。
 *
 * 并行泳道库名隔离（阶段 4 S2 纪律，2026-11-22 T02 增量）：库名默认 uwork_cloud_it 不变；
 * 注入 SPRING_DATASOURCE_URL（或系统属性 spring.datasource.url）时从 JDBC URL 解析库名，
 * 与测试数据源保持同一库名——注入方式本地使用、不提交。
 */
final class ItDatabase {

    private static final String ROOT_URL = "jdbc:mysql://127.0.0.1:3306/?connectionTimeZone=UTC";
    private static final String DB = resolveDbName();
    private static final String DB_URL =
            "jdbc:mysql://127.0.0.1:3306/" + DB + "?connectionTimeZone=UTC";

    private ItDatabase() {}

    private static String resolveDbName() {
        String url = System.getenv("SPRING_DATASOURCE_URL");
        if (url == null || url.isBlank()) {
            url = System.getProperty("spring.datasource.url");
        }
        if (url != null && !url.isBlank()) {
            var matcher =
                    java.util.regex.Pattern.compile("jdbc:mysql://[^/]+/([A-Za-z0-9_]+)")
                            .matcher(url);
            if (matcher.find()) {
                return matcher.group(1);
            }
        }
        return "uwork_cloud_it";
    }

    /** 泳道库 JDBC URL（既有内联硬编码库名统一收敛处——阶段 5 T-d02 修复既有问题）。 */
    static String dbUrl() {
        return DB_URL;
    }

    /** 泳道库名（CloudSchemaIT 等按库名寻址的用例共用）。 */
    static String laneDbName() {
        return DB;
    }

    /**
     * 类路径迁移链版本升序清单（db/migration/V{N}__*.sql，§2.7.1 结构真源）。
     * IT 断言 flyway_schema_history 时以本清单为期望：迁移链演进（新增 V{n}）自动纳入，
     * 断言不硬编码最高版本、不再滞后（T20 移交修复口径）。
     */
    static List<Integer> expectedMigrationVersions() {
        try {
            var folder = new org.springframework.core.io.ClassPathResource("db/migration").getFile();
            var namePattern = java.util.regex.Pattern.compile("V(\\d+)__.*\\.sql");
            List<Integer> versions = new ArrayList<>();
            var files = folder.listFiles();
            if (files != null) {
                for (var file : files) {
                    var matcher = namePattern.matcher(file.getName());
                    if (matcher.matches()) {
                        versions.add(Integer.valueOf(matcher.group(1)));
                    }
                }
            }
            java.util.Collections.sort(versions);
            if (versions.isEmpty()) {
                throw new IllegalStateException("类路径迁移链为空（db/migration 缺失）");
            }
            return List.copyOf(versions);
        } catch (java.io.IOException e) {
            throw new IllegalStateException("解析类路径迁移链失败", e);
        }
    }

    /** 清空账本流水（只追加触发器拦 DELETE：先摘后建，原样重建 V1__init_schema.sql §2.7.1）。 */
    static void clearLedgerEntries(org.springframework.jdbc.core.JdbcTemplate jdbc) {
        try (Connection conn = DriverManager.getConnection(DB_URL, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP TRIGGER IF EXISTS ledger_no_update");
            st.execute("DROP TRIGGER IF EXISTS ledger_no_delete");
            jdbc.update("DELETE FROM business_credit_ledger_entry");
            st.execute("CREATE TRIGGER ledger_no_update BEFORE UPDATE ON business_credit_ledger_entry"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_credit_ledger_entry is append-only'");
            st.execute("CREATE TRIGGER ledger_no_delete BEFORE DELETE ON business_credit_ledger_entry"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_credit_ledger_entry is append-only'");
        } catch (Exception e) {
            throw new IllegalStateException("账本清理失败", e);
        }
    }

    /** 清空商业化测试数据，仅在测试准备阶段暂时移除不可变触发器。 */
    static void clearCommercialData(org.springframework.jdbc.core.JdbcTemplate jdbc) {
        try (Connection conn = DriverManager.getConnection(DB_URL, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP TRIGGER IF EXISTS plan_snapshot_no_update");
            st.execute("DROP TRIGGER IF EXISTS plan_snapshot_no_delete");
            st.execute("DROP TRIGGER IF EXISTS ledger_no_update");
            st.execute("DROP TRIGGER IF EXISTS ledger_no_delete");
            jdbc.update("DELETE FROM business_credit_ledger_entry");
            jdbc.update("DELETE FROM business_credit_lot");
            jdbc.update("DELETE FROM business_billing_subject");
            jdbc.update("DELETE FROM business_order");
            jdbc.update("DELETE FROM business_organization_member_quota");
            jdbc.update("DELETE FROM business_organization_policy");
            jdbc.update("DELETE FROM business_organization_invitation");
            jdbc.update("DELETE FROM business_subscription");
            jdbc.update("DELETE FROM business_plan_snapshot");
            jdbc.update("DELETE FROM business_plan");
            st.execute("CREATE TRIGGER ledger_no_update BEFORE UPDATE ON business_credit_ledger_entry"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_credit_ledger_entry is append-only'");
            st.execute("CREATE TRIGGER ledger_no_delete BEFORE DELETE ON business_credit_ledger_entry"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_credit_ledger_entry is append-only'");
            st.execute("CREATE TRIGGER plan_snapshot_no_update BEFORE UPDATE ON business_plan_snapshot"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_plan_snapshot is immutable'");
            st.execute("CREATE TRIGGER plan_snapshot_no_delete BEFORE DELETE ON business_plan_snapshot"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_plan_snapshot is immutable'");
        } catch (Exception e) {
            throw new IllegalStateException("商业化测试数据清理失败", e);
        }
    }

    static synchronized void reset() {
        IllegalStateException lastFailure = null;
        for (int attempt = 0; attempt < 4; attempt++) {
            try {
                ensureDatabase();
                rebuildTables();
                return;
            } catch (Exception e) {
                lastFailure =
                        new IllegalStateException("IT 库重建失败（第 " + (attempt + 1) + " 次）", e);
                try {
                    Thread.sleep(500L * (attempt + 1));
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        throw lastFailure;
    }

    /** 建泳道库（已存在则不动）。包内可见：只清表不整库重建的用例（如定向迁移测试）须先确保库在。 */
    static void ensureDatabase() throws Exception {
        try (Connection conn = DriverManager.getConnection(ROOT_URL, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("CREATE DATABASE IF NOT EXISTS " + DB
                    + " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci");
        }
    }

    /** FK 关闭后逐表 DROP（先视图后表，含 flyway_schema_history），再重放迁移链——语义等同 DROP/CREATE 空库重建。 */
    private static void rebuildTables() throws Exception {
        dropAllTables();
        migrate();
    }

    /** 表级清空（含 flyway_schema_history）：净库等价物，不触发库目录删除路径。 */
    static void dropAllTables() throws Exception {
        try (Connection conn = DriverManager.getConnection(DB_URL, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("SET FOREIGN_KEY_CHECKS=0");
            List<String> views = new ArrayList<>();
            List<String> tables = new ArrayList<>();
            try (ResultSet rs = st.executeQuery(
                    "SELECT table_name, table_type FROM information_schema.tables"
                            + " WHERE table_schema = '" + DB + "'")) {
                while (rs.next()) {
                    if ("VIEW".equals(rs.getString(2))) {
                        views.add(rs.getString(1));
                    } else {
                        tables.add(rs.getString(1));
                    }
                }
            }
            for (String view : views) {
                st.execute("DROP VIEW IF EXISTS `" + view + "`");
            }
            for (String table : tables) {
                st.execute("DROP TABLE IF EXISTS `" + table + "`");
            }
            st.execute("SET FOREIGN_KEY_CHECKS=1");
        }
    }

    /** 迁移链重放与启动同源；隔离 IT 显式授权 V5，生产默认守卫不变。 */
    static void migrate() {
        Flyway.configure()
                .dataSource(DB_URL, "uwork", "uwork")
                .placeholders(Map.of("commercial_reset_authorized", "true", "model_level_reset_authorized", "true", "price_legacy_reset_authorized", "false", "price_time_band_holiday_drop_authorized", "false", "legacy_pricing_snapshot_cleanup_authorized", "false", "per_ktok_pricing_snapshot_cleanup_authorized", "false", "concurrency_limit_drop_authorized", "false"))
                .load()
                .migrate();
    }
}
