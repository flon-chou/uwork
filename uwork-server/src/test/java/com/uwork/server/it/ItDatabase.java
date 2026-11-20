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

    private static final String ROOT_URL = "jdbc:mysql://127.0.0.1:13306/?connectionTimeZone=UTC";
    private static final String DB = "uwork_cloud_it";

    private ItDatabase() {}

    /** 清空账本流水（只追加触发器拦 DELETE：root 直连先摘后建，原样重建 cloud_schema.sql §2.7.1）。 */
    static void clearLedgerEntries(org.springframework.jdbc.core.JdbcTemplate jdbc) {
        try (Connection conn = DriverManager.getConnection(
                        "jdbc:mysql://127.0.0.1:13306/" + DB + "?connectionTimeZone=UTC", "root", "uwork");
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
        try (Connection conn = DriverManager.getConnection(ROOT_URL, "root", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP DATABASE IF EXISTS " + DB);
            st.execute(
                    "CREATE DATABASE " + DB + " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci");
            st.execute("GRANT ALL ON " + DB + ".* TO 'uwork'@'%'");
        } catch (Exception e) {
            throw new IllegalStateException("IT 库重建失败", e);
        }
        try (Connection conn =
                DriverManager.getConnection(
                        "jdbc:mysql://127.0.0.1:13306/" + DB + "?connectionTimeZone=UTC",
                        "root",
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
