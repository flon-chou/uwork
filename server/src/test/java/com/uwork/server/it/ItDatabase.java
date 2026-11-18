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
