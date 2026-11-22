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
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.support.EncodedResource;
import org.springframework.jdbc.datasource.init.ScriptUtils;

/** 云端 schema 空库整脚本执行与探针（GUARDRAIL-10；真源=软件设计 §2.7.1；库名随泳道注入解析）。 */
@Tag("it")
class CloudSchemaIT {

    private static final String ROOT_URL = "jdbc:mysql://127.0.0.1:3306/?connectionTimeZone=UTC";
    // 泳道库隔离（阶段 5 T-d02 修复既有问题）：注入 SPRING_DATASOURCE_URL 时从 URL 解析库名
    //（ItDatabase 形制），不再硬编码 uwork_cloud_it（DROP DATABASE 会误伤他泳道库）
    private static final String DB = ItDatabase.laneDbName();

    @Test
    void schemaScriptBuildsAllTables() throws Exception {
        try (Connection conn = DriverManager.getConnection(ROOT_URL, "uwork", "uwork");
                Statement st = conn.createStatement()) {
            st.execute("DROP DATABASE IF EXISTS " + DB);
            st.execute(
                    "CREATE DATABASE " + DB + " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci");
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
                // 表数真源=脚本自身解析（T01：不沿用旧常量；增删表先改 §2.7.1 脚本）
                List<String> declared = declaredTableNames();
                assertEquals(
                        declared.size(),
                        names.size(),
                        "库中表数应与脚本声明一致（软件设计 §2.6.1/§2.7.1）");
                assertEquals(
                        declared.stream().sorted().collect(Collectors.toList()),
                        names.stream().sorted().collect(Collectors.toList()),
                        "库中表集应与脚本声明一致（软件设计 §2.6.1/§2.7.1）");
                // 49 表=§2.6.1 云端清单登记数（阶段 5 T-c06 增 business_diagnostic_event，48→49）
                assertEquals(
                        49, names.size(), "云端表数应与 §2.6.1 登记一致（49 张）");
                assertTrue(names.contains("business_diagnostic_event"),
                        "business_diagnostic_event 必须存在（US-PLT-17 聚合，Q-5 裁定）");
                assertTrue(
                        names.stream()
                                .allMatch(
                                        n ->
                                                n.startsWith("business_")
                                                        || n.startsWith("system_")),
                        "全部表须为 business_/system_ 前缀（软件设计 §2.10）");
                assertTrue(names.contains("business_credit_lot"), "business_credit_lot 必须存在");
                assertTrue(
                        names.contains("business_auth_refresh_token"),
                        "business_auth_refresh_token 必须存在（T02 轮换历史）");
                assertTrue(
                        names.contains("system_reconcile_run"),
                        "system_reconcile_run 必须存在（T09 对账结果）");
            }
        }
    }

    /** 解析 cloud_schema.sql 的 CREATE TABLE 清单（与 §2.7.1 同一真源）。 */
    private static List<String> declaredTableNames() throws Exception {
        String sql =
                new String(
                        new ClassPathResource("db/cloud_schema.sql")
                                .getInputStream()
                                .readAllBytes(),
                        StandardCharsets.UTF_8);
        Pattern pattern = Pattern.compile("(?m)^CREATE TABLE (\\w+)");
        Matcher matcher = pattern.matcher(sql);
        List<String> declared = new ArrayList<>();
        while (matcher.find()) {
            declared.add(matcher.group(1));
        }
        assertTrue(declared.size() >= 45, "脚本至少应声明既有 45 表");
        return declared;
    }
}
