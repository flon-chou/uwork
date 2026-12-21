package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.test.context.TestPropertySource;
import com.uwork.server.common.PasswordHasher;

/**
 * 云端迁移冒烟（GUARDRAIL-10；真源=软件设计 §2.7.1 迁移链；库名随泳道注入解析）。
 *
 * <p>净库等价（逐表清空，含 flyway_schema_history）后由**服务启动自动迁移**建库：本类独占一份
 * Spring 上下文缓存键（uwork.it.context），保证上下文在此首次启动、Flyway 自动配置真实执行
 * 类路径迁移链全量——与部署形态同路径，而非仅调 Flyway API。断言迁移后表集（迁移链动态解析）、
 * 已应用版本=类路径迁移链（不硬编码最高版本，新增迁移自动纳入）、完整发件邮箱列、旧值迁移、
 * 会话域列、首个运营账号种子、套餐快照与无体验套餐种子。
 */
@Tag("it")
@SpringBootTest
@TestPropertySource(properties = {
    "uwork.it.context=flyway-startup-migration",
    "spring.flyway.placeholders.commercial_reset_authorized=true",
    "spring.flyway.placeholders.model_level_reset_authorized=true"
})
class CloudSchemaIT {

    /** 首个运营账号种子口令（明文登记于软件设计 §7.10「部署与初始化」，D-1 裁定）。 */
    private static final String SEED_PASSWORD = "UWork@2026";

    private static final String DB = ItDatabase.laneDbName();

    /** 净库等价：清空全部表（含迁移历史），交由上下文启动时的自动迁移重建。 */
    @BeforeAll
    static void cleanDatabase() throws Exception {
        ItDatabase.dropAllTables();
    }

    @Autowired JdbcTemplate jdbc;

    @Test
    void startupMigrationBuildsAllTables() throws Exception {
        // 泳道库隔离（阶段 5 T-d02 修复既有问题）：库名随 ItDatabase 泳道注入解析，不硬编码
        assertThat(ItDatabase.laneDbName()).isEqualTo(DB);
        List<String> names = tableNames();
        // 表数真源=迁移链全量 DROP/CREATE TABLE 按版本序合并结果（动态解析，不逐迁移手工登记）
        List<String> declared = declaredTableNames();
        assertEquals(
                declared.size(),
                names.size(),
                "库中表数应与迁移链合并结果一致（软件设计 §2.6.1/§2.7.1）");
        assertEquals(
                declared.stream().sorted().collect(Collectors.toList()),
                names.stream().sorted().collect(Collectors.toList()),
                "库中表集应与迁移链合并结果一致（软件设计 §2.6.1/§2.7.1）");
        assertFalse(names.contains("business_plan_version"), "旧套餐版本表必须删除");
        assertFalse(names.contains("business_plan_version_limit"), "旧套餐限额表必须删除");
        assertTrue(names.contains("business_plan_snapshot"), "business_plan_snapshot 必须存在");
        assertTrue(names.contains("business_diagnostic_event"),
                "business_diagnostic_event 必须存在（US-PLT-17 聚合，Q-5 裁定）");
        assertTrue(
                names.stream()
                        .allMatch(
                                n ->
                                        n.startsWith("business_")
                                                        || n.startsWith("system_")),
                        "全部业务表须为 business_/system_ 前缀（软件设计 §2.10）");
        assertTrue(names.contains("business_credit_lot"), "business_credit_lot 必须存在");
        assertTrue(
                names.contains("business_auth_refresh_token"),
                "business_auth_refresh_token 必须存在（T02 轮换历史）");
        assertTrue(
                names.contains("system_reconcile_run"),
                "system_reconcile_run 必须存在（T09 对账结果）");
        for (String table : List.of("business_order", "business_subscription", "business_credit_lot")) {
            Integer snapshotColumns =
                    jdbc.queryForObject(
                            "SELECT COUNT(*) FROM information_schema.columns"
                                    + " WHERE table_schema = ? AND table_name = ?"
                                    + " AND column_name = 'plan_snapshot_id'",
                            Integer.class,
                            DB,
                            table);
            assertThat(snapshotColumns).as(table + " 的 plan_snapshot_id 列").isEqualTo(1);
            Integer legacyColumns =
                    jdbc.queryForObject(
                            "SELECT COUNT(*) FROM information_schema.columns"
                                    + " WHERE table_schema = ? AND table_name = ?"
                                    + " AND column_name = 'plan_version_id'",
                            Integer.class,
                            DB,
                            table);
            assertThat(legacyColumns).as(table + " 不得保留 plan_version_id").isZero();
        }
        // 迁移历史：类路径迁移链全量成功应用（服务启动自动迁移的直证；
        // 期望=V{N}__*.sql 清单动态解析，新增迁移自动纳入，不硬编码最高版本防滞后）
        List<Integer> versions =
                jdbc.queryForList(
                        "SELECT version FROM flyway_schema_history WHERE success = TRUE"
                                + " ORDER BY installed_rank",
                        Integer.class);
        assertThat(versions)
                .as("已应用的迁移版本应与类路径迁移链一致")
                .containsExactlyElementsOf(ItDatabase.expectedMigrationVersions());
        List<String> triggerNames =
                jdbc.queryForList(
                        "SELECT trigger_name FROM information_schema.triggers"
                                + " WHERE trigger_schema = ? ORDER BY trigger_name",
                        String.class,
                        DB);
        assertThat(triggerNames)
                .as("账本与快照各保留 UPDATE/DELETE 拒绝触发器")
                .containsExactlyInAnyOrder(
                        "ledger_no_update",
                        "ledger_no_delete",
                        "plan_snapshot_no_update",
                        "plan_snapshot_no_delete");
        // 净库口径：库字符集与排序规则（§2.7.1 前置）
        Map<String, Object> schema =
                jdbc.queryForMap(
                        "SELECT default_character_set_name, default_collation_name"
                                + " FROM information_schema.schemata WHERE schema_name = ?",
                        DB);
        assertThat(String.valueOf(schema.get("DEFAULT_CHARACTER_SET_NAME"))).isEqualTo("utf8mb4");
        assertThat(String.valueOf(schema.get("DEFAULT_COLLATION_NAME")))
                .isEqualTo("utf8mb4_0900_ai_ci");
    }

    @Test
    void BYOK调用记录表不含密钥与完整地址列() {
        List<String> columns = jdbc.queryForList(
                "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()"
                        + " AND TABLE_NAME = 'business_byok_call_record'",
                String.class);
        assertThat(columns).contains("upstream_host", "model_id", "usage_precision", "request_digest");
        assertThat(columns).noneMatch(name -> name.contains("api_key") || name.contains("base_url"));
    }

    /** V4 当前态：完整发件邮箱为非空 VARCHAR(320)，旧域名列已移除。 */
    @Test
    void emailConfigUsesFullSenderAddressColumn() {
        Map<String, Object> column =
                jdbc.queryForMap(
                        "SELECT is_nullable, column_type FROM information_schema.columns"
                                + " WHERE table_schema = ? AND table_name = 'system_email_config'"
                                + " AND column_name = 'from_email'",
                        DB);
        assertThat(String.valueOf(column.get("IS_NULLABLE"))).isEqualTo("NO");
        assertThat(String.valueOf(column.get("COLUMN_TYPE"))).isEqualTo("varchar(320)");
        Integer legacyColumns =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM information_schema.columns"
                                + " WHERE table_schema = ? AND table_name = 'system_email_config'"
                                + " AND column_name = 'from_domain'",
                        Integer.class,
                        DB);
        assertThat(legacyColumns).isZero();
    }

    /** V4 旧值行为：域名补 noreply@，已有完整邮箱原样保留；直接执行真实迁移脚本。 */
    @Test
    void v4MigrationPreservesFullEmailAndPrefixesLegacyDomain() throws Exception {
        try (Connection conn = DriverManager.getConnection(ItDatabase.dbUrl(), "uwork", "uwork");
                Statement st = conn.createStatement()) {
            try {
                // 临时表遮蔽同名真实表，既执行未改写的 V4 脚本，又不破坏当前态迁移结果
                st.execute("CREATE TEMPORARY TABLE system_email_config ("
                        + "version INT PRIMARY KEY, from_domain VARCHAR(253) NOT NULL)");
                st.executeUpdate("INSERT INTO system_email_config (version, from_domain) VALUES"
                        + " (1, 'legacy.example'), (2, 'sender@example.com')");

                ScriptUtils.executeSqlScript(
                        conn, new ClassPathResource("db/migration/V4__email_from_address.sql"));

                List<String> migrated = new ArrayList<>();
                try (var rs = st.executeQuery(
                        "SELECT from_email FROM system_email_config ORDER BY version")) {
                    while (rs.next()) {
                        migrated.add(rs.getString(1));
                    }
                }
                assertThat(migrated)
                        .containsExactly("noreply@legacy.example", "sender@example.com");

                List<String> columns = new ArrayList<>();
                try (var rs = st.executeQuery("SHOW COLUMNS FROM system_email_config")) {
                    while (rs.next()) {
                        columns.add(rs.getString("Field"));
                        if ("from_email".equals(rs.getString("Field"))) {
                            assertThat(rs.getString("Type")).isEqualTo("varchar(320)");
                            assertThat(rs.getString("Null")).isEqualTo("NO");
                        }
                    }
                }
                assertThat(columns).containsExactly("version", "from_email");
            } finally {
                st.execute("DROP TEMPORARY TABLE IF EXISTS system_email_config");
            }
        }
    }

    /** 会话域列（V2）：非空、缺省 user、仅 user/admin 两值（CHECK 约束真拦截）。 */
    @Test
    void sessionChannelColumnRejectsUnknownDomain() throws Exception {
        Map<String, Object> column =
                jdbc.queryForMap(
                        "SELECT is_nullable, column_default, column_type FROM information_schema.columns"
                                + " WHERE table_schema = ? AND table_name = 'business_auth_session'"
                                + " AND column_name = 'channel'",
                        DB);
        assertThat(String.valueOf(column.get("IS_NULLABLE"))).isEqualTo("NO");
        // MySQL 8 的 COLUMN_DEFAULT 对字符串缺省带引号返回（'user'），以行为断言为准
        assertThat(String.valueOf(column.get("COLUMN_DEFAULT"))).contains("user");
        assertThat(String.valueOf(column.get("COLUMN_TYPE"))).isEqualTo("varchar(16)");
        Integer checks =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM information_schema.table_constraints"
                                + " WHERE constraint_schema = ? AND table_name = 'business_auth_session'"
                                + " AND constraint_type = 'CHECK'",
                        Integer.class,
                        DB);
        assertThat(checks).as("business_auth_session 的 CHECK 约束数").isEqualTo(1);
        // 行为红验：域外取值被数据库拒绝；缺省落 user（同一事务内验证后回滚，不留行）
        try (Connection conn = DriverManager.getConnection(ItDatabase.dbUrl(), "uwork", "uwork")) {
            conn.setAutoCommit(false);
            try (Statement st = conn.createStatement()) {
                SQLException rejected =
                        assertThrows(
                                SQLException.class,
                                () ->
                                        st.executeUpdate(
                                                "INSERT INTO business_auth_session (id, account_id, channel,"
                                                        + " policy_version, expires_at) VALUES ('chk000000001',"
                                                        + " 'acctest00001', 'ops', 1, NOW(6))"));
                assertThat(rejected.getMessage()).contains("Check constraint");
                st.executeUpdate(
                        "INSERT INTO business_auth_session (id, account_id, policy_version, expires_at)"
                                + " VALUES ('chk000000002', 'acctest00001', 1, NOW(6))");
                try (var rs = st.executeQuery(
                        "SELECT channel FROM business_auth_session WHERE id = 'chk000000002'")) {
                    assertTrue(rs.next());
                    assertEquals("user", rs.getString(1), "未指定域的会话缺省 user");
                }
            } finally {
                conn.rollback();
            }
        }
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM business_auth_session WHERE id LIKE 'chk00000000_'",
                                Integer.class))
                .isZero();
    }

    /** 首个运营账号种子（V3，§7.10）：开箱可经运营入口登录；哈希与 PasswordHasher 同款。 */
    @Test
    void bootstrapAdminSeedIsLoginReady() {
        Map<String, Object> seed =
                jdbc.queryForMap(
                        "SELECT id, primary_email, display_name, platform_role, status, password_hash,"
                                + " email_verified_at FROM business_account WHERE id = 'ops000000001'");
        assertThat(seed.get("PRIMARY_EMAIL")).isEqualTo("super@uwork.io");
        assertThat(seed.get("DISPLAY_NAME")).isEqualTo("平台运营");
        assertThat(seed.get("PLATFORM_ROLE")).isEqualTo("operator");
        assertThat(seed.get("STATUS")).isEqualTo("active");
        assertThat(seed.get("EMAIL_VERIFIED_AT")).isNotNull();
        String hash = String.valueOf(seed.get("PASSWORD_HASH"));
        // §7.5 Argon2id 唯一算法：种子口令可验、异码恒拒（哈希若与校验器不同款即红）
        assertThat(hash).startsWith("$argon2id$");
        assertTrue(PasswordHasher.verify(SEED_PASSWORD, hash), "种子口令须可登录");
        assertFalse(PasswordHasher.verify(SEED_PASSWORD + "x", hash), "异码须被拒");
        // 直接建号仅限本迁移一次：净库仅此一个账号
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_account", Integer.class))
                .isEqualTo(1);
        // bootstrap 审计（actor_type='system'）
        List<Map<String, Object>> audits =
                jdbc.queryForList(
                        "SELECT actor_type, actor_id, action, subject_type, subject_id, outcome"
                                + " FROM system_audit_event WHERE action = 'operator.bootstrap'");
        assertThat(audits).hasSize(1);
        assertThat(audits.get(0).get("ACTOR_TYPE")).isEqualTo("system");
        assertThat(audits.get(0).get("ACTOR_ID")).isEqualTo("bootstrap");
        assertThat(audits.get(0).get("SUBJECT_TYPE")).isEqualTo("account");
        assertThat(audits.get(0).get("SUBJECT_ID")).isEqualTo("ops000000001");
        assertThat(audits.get(0).get("OUTCOME")).isEqualTo("success");
    }

    /** 体验套餐种子不随库写入（§5.3 改判）：运营创建并上架后才启用发放。 */
    @Test
    void trialSeedIsNotShipped() {
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_plan", Integer.class))
                .as("净库无任何套餐行")
                .isZero();
    }

    /** V6 当前态：快照保留内部 code，并强制同一时间仅一个在售体验套餐。 */
    @Test
    void planSnapshotContractIncludesCodeAndUniqueActiveTrial() {
        Map<String, Object> snapshotCode =
                jdbc.queryForMap(
                        "SELECT is_nullable, column_type FROM information_schema.columns"
                                + " WHERE table_schema = ? AND table_name = 'business_plan_snapshot'"
                                + " AND column_name = 'code'",
                        DB);
        assertThat(String.valueOf(snapshotCode.get("IS_NULLABLE"))).isEqualTo("NO");
        assertThat(String.valueOf(snapshotCode.get("COLUMN_TYPE"))).isEqualTo("varchar(64)");

        Map<String, Object> activeTrial =
                jdbc.queryForMap(
                        "SELECT non_unique, column_name FROM information_schema.statistics"
                                + " WHERE table_schema = ? AND table_name = 'business_plan'"
                                + " AND index_name = 'uq_plan_active_trial'"
                                + " AND column_name = 'active_trial'",
                        DB);
        assertThat(((Number) activeTrial.get("NON_UNIQUE")).intValue()).isZero();
        assertThat(activeTrial.get("COLUMN_NAME")).isEqualTo("active_trial");
    }

    /** 业务表清单（flyway_schema_history 为框架表豁免，§2.8）。 */
    private List<String> tableNames() {
        return jdbc.queryForList(
                "SELECT table_name FROM information_schema.tables"
                        + " WHERE table_schema = ? AND table_type = 'BASE TABLE'"
                        + " AND table_name <> 'flyway_schema_history'",
                String.class,
                DB);
    }

    /**
     * 解析类路径迁移链全量 V*.sql，按版本序合并 DROP/CREATE TABLE 得当前态表集
     * （动态跟随演进：后续迁移新增/删除表自动纳入，不逐个手工登记防滞后）。
     */
    private static List<String> declaredTableNames() throws Exception {
        var folder = new ClassPathResource("db/migration").getFile();
        var files = folder.listFiles();
        if (files == null || files.length == 0) {
            throw new IllegalStateException("类路径迁移链为空（db/migration 缺失）");
        }
        Arrays.sort(files, java.util.Comparator.comparingInt(file -> versionOf(file.getName())));
        List<String> declared = new ArrayList<>();
        for (var file : files) {
            String script =
                    new String(
                            new ClassPathResource("db/migration/" + file.getName())
                                    .getInputStream()
                                    .readAllBytes(),
                            StandardCharsets.UTF_8);
            Matcher matcher =
                    Pattern.compile("(?m)^DROP TABLE IF EXISTS (\\w+);").matcher(script);
            while (matcher.find()) {
                declared.remove(matcher.group(1));
            }
            matcher = Pattern.compile("(?m)^CREATE TABLE (\\w+)").matcher(script);
            while (matcher.find()) {
                if (!declared.contains(matcher.group(1))) {
                    declared.add(matcher.group(1));
                }
            }
        }
        assertTrue(declared.size() >= 45, "迁移链至少应声明既有 45 表");
        return declared;
    }

    /** 迁移文件名 V{N}__x.sql 的版本号。 */
    private static int versionOf(String fileName) {
        Matcher matcher = Pattern.compile("V(\\d+)__.*\\.sql").matcher(fileName);
        assertTrue(matcher.matches(), "迁移文件名不符合 V{N}__x.sql：" + fileName);
        return Integer.parseInt(matcher.group(1));
    }
}
