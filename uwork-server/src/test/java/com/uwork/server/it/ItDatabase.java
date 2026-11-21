package com.uwork.server.it;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.support.EncodedResource;
import org.springframework.jdbc.datasource.init.ScriptUtils;

/**
 * IT 真库设施：表级重建 uwork_cloud_it（CREATE IF NOT EXISTS＋FK 关闭逐表 DROP＋整脚本重建，
 * GUARDRAIL-10，ADR-022 直调真库）。不再 DROP DATABASE：库目录删除与 InnoDB 异步回收存在
 * 孤儿目录竞态（errno 3678，verify §7 登记风险、2026-11-21 审计 P1-1 实测复发）；表级 DROP
 * 语义等同空库重建且不触发库目录删除路径。短退避重试覆盖全序列（含瞬时链路中断）。
 */
final class ItDatabase {

    private static final String ROOT_URL = "jdbc:mysql://127.0.0.1:3306/?connectionTimeZone=UTC";
    private static final String DB = "uwork_cloud_it";
    private static final String DB_URL =
            "jdbc:mysql://127.0.0.1:3306/" + DB + "?connectionTimeZone=UTC";

    private ItDatabase() {}

    /** 清空账本流水（只追加触发器拦 DELETE：先摘后建，原样重建 cloud_schema.sql §2.7.1）。 */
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

    private static void ensureDatabase() throws Exception {
        try (Connection conn = DriverManager.getConnection(ROOT_URL, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("CREATE DATABASE IF NOT EXISTS " + DB
                    + " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci");
        }
    }

    /** FK 关闭后逐表 DROP（先视图后表），再整脚本重建——语义等同 DROP/CREATE 空库重建。 */
    private static void rebuildTables() throws Exception {
        try (Connection conn = DriverManager.getConnection(DB_URL, "uwork", "uwork")) {
            try (Statement st = conn.createStatement()) {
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
            ScriptUtils.executeSqlScript(
                    conn,
                    new EncodedResource(
                            new ClassPathResource("db/cloud_schema.sql"), StandardCharsets.UTF_8));
        }
    }
}
