package com.uwork.server.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.support.EncodedResource;
import org.springframework.jdbc.datasource.init.ScriptUtils;

/** 云端 schema 空库整脚本执行与探针（GUARDRAIL-10；真源=软件设计 §2.7.1）。 */
@Tag("it")
class CloudSchemaIT {

    private static final String ROOT_URL = "jdbc:mysql://127.0.0.1:13306/?connectionTimeZone=UTC";
    private static final String DB = "uwork_cloud_it";

    @Test
    void schemaScriptBuildsAllTables() throws Exception {
        try (Connection conn = DriverManager.getConnection(ROOT_URL, "root", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP DATABASE IF EXISTS " + DB);
            st.execute(
                    "CREATE DATABASE " + DB + " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci");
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
            try (Statement st = conn.createStatement();
                    ResultSet rs =
                            st.executeQuery(
                                    "SELECT table_name FROM information_schema.tables"
                                            + " WHERE table_schema='"
                                            + DB
                                            + "' AND table_type='BASE TABLE'")) {
                List<String> names = new ArrayList<>();
                while (rs.next()) {
                    names.add(rs.getString(1));
                }
                assertEquals(45, names.size(), "表数量应为 45（软件设计 §2.6.1）");
                assertTrue(
                        names.stream()
                                .allMatch(
                                        n ->
                                                n.startsWith("business_")
                                                        || n.startsWith("system_")),
                        "全部表须为 business_/system_ 前缀（软件设计 §2.10）");
                assertTrue(names.contains("business_credit_lot"), "business_credit_lot 必须存在");
            }
        }
    }
}
