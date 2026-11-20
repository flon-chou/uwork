package com.uwork.server.it;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.support.EncodedResource;
import org.springframework.jdbc.datasource.init.ScriptUtils;

/** IT 真库设施：DROP/CREATE uwork_cloud_it 并整脚本重建 schema（GUARDRAIL-10，ADR-022 直调真库）。 */
final class ItDatabase {

    private static final String ROOT_URL = "jdbc:mysql://127.0.0.1:3306/?connectionTimeZone=UTC";
    private static final String DB = "uwork_cloud_it";

    private ItDatabase() {}

    /** 清空账本流水（只追加触发器拦 DELETE：先摘后建，原样重建 cloud_schema.sql §2.7.1）。 */
    static void clearLedgerEntries(org.springframework.jdbc.core.JdbcTemplate jdbc) {
        try (Connection conn = DriverManager.getConnection(
                        "jdbc:mysql://127.0.0.1:3306/" + DB + "?connectionTimeZone=UTC", "uwork", "uwork");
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
        // DROP/CREATE 与残留连接（被杀 IT 进程/子 JVM 池）存在竞态：InnoDB 偶发孤儿目录
        // （"schema directory ... was found/already exists"）。确定性自愈：短退避重试，
        // 每次重试前再 DROP 一次（多数竞态在下一轮 DROP 后即可创建）
        IllegalStateException lastFailure = null;
        for (int attempt = 0; attempt < 4; attempt++) {
            try (Connection conn = DriverManager.getConnection(ROOT_URL, "uwork", "uwork");
                    Statement st = conn.createStatement()) {
                st.execute("DROP DATABASE IF EXISTS " + DB);
                st.execute(
                        "CREATE DATABASE " + DB + " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci");
                lastFailure = null;
                break;
            } catch (Exception e) {
                lastFailure = new IllegalStateException("IT 库重建失败（第 " + (attempt + 1) + " 次）", e);
                try {
                    Thread.sleep(500L * (attempt + 1));
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        if (lastFailure != null) {
            throw lastFailure;
        }
        try (Connection conn =
                DriverManager.getConnection(
                        "jdbc:mysql://127.0.0.1:3306/" + DB + "?connectionTimeZone=UTC",
                        "uwork",
                        "uwork")) {
            ScriptUtils.executeSqlScript(
                    conn,
                    new EncodedResource(
                            new ClassPathResource("db/cloud_schema.sql"), StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new IllegalStateException("IT schema 执行失败", e);
        }
    }
}
