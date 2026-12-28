package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * V19 平台模型 ID 回填与渠道供应商唯一键（ADR-028）：先迁到 V18、写入旧形态数据（含历史表），
 * 再执行新迁移。断言当前配置全部回填、历史表逐行不变；各类异常数据让迁移失败并给出明细，
 * 失败后所有表逐行保持原样（不猜测处理、不删数据）。
 *
 * <p>不起 Spring 上下文：直接经 Flyway API 定向迁移泳道库（库名随 SPRING_DATASOURCE_URL 解析）。
 */
@Tag("it")
class ModelIdBackfillMigrationIT {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String DB = ItDatabase.laneDbName();
    private static final Map<String, String> PLACEHOLDERS = Map.of(
            "commercial_reset_authorized", "true", "model_level_reset_authorized", "true",
            "price_legacy_reset_authorized", "false",
                        "price_time_band_holiday_drop_authorized", "false",
                        "legacy_pricing_snapshot_cleanup_authorized", "false",
                        "concurrency_limit_drop_authorized", "false");

    /** 回填只改当前配置；历史账单、调用记录、诊断事件、账单价格快照保持原样（D27）。 */
    private static final List<String> CURRENT_CONFIG = List.of(
            "business_model_channel", "business_model_overlay", "business_model_price",
            "business_provider_price", "business_model_time_band");
    private static final List<String> HISTORY = List.of(
            "business_usage_record", "business_gateway_call_record", "business_byok_call_record",
            "business_diagnostic_event");

    /** dev 库现有渠道目录原样（含能力标签与自带斜杠的上游 ID）。 */
    private static final String DEV_CATALOG = "["
            + "{\"model_id\": \"qwen3.8-flash\", \"capabilities\": [\"text\", \"thinking\", \"multimodal\"],"
            + " \"upstream_model_id\": \"qwen3.8-flash\"},"
            + "{\"model_id\": \"qwen4-max\", \"capabilities\": [\"text\", \"thinking\", \"multimodal\"],"
            + " \"upstream_model_id\": \"qwen4-max\"},"
            + "{\"model_id\": \"deepseek-v4.1-flash-1017\", \"upstream_model_id\": \"deepseek-v4.1-flash-1017\"},"
            + "{\"model_id\": \"deepseek-v4.1-flash-1214\", \"upstream_model_id\": \"deepseek-v4.1-flash-1214\"},"
            + "{\"model_id\": \"MiniMax/MiniMax-M4\", \"upstream_model_id\": \"MiniMax/MiniMax-M4\"}]";
    /** 96 字符上限内最长的上游 ID（"zhipu/" 占 6 字符）。 */
    private static final String LONGEST_UPSTREAM = "b".repeat(90);

    private final JdbcTemplate jdbc = new JdbcTemplate(
            new DriverManagerDataSource(ItDatabase.dbUrl(), "uwork", "uwork"));

    @BeforeEach
    void rebuildAtV18WithLegacyShape() throws Exception {
        ItDatabase.ensureDatabase();
        dropBackfillProcedure();
        ItDatabase.dropAllTables();
        flyway("18").migrate();
        seedLegacyShape();
    }

    /**
     * 迁移失败时 CALL 之后的 DROP PROCEDURE 不再执行，辅助存储过程会留在库里；真实环境重跑前经
     * flyway repair 清失败记录、V19 首句自行清掉它。这里在每个用例前后清掉，避免只清表的重建被
     * Flyway 以「非空库无迁移历史」拒绝。
     */
    @AfterEach
    void dropLeftoverBackfillProcedure() {
        dropBackfillProcedure();
    }

    @AfterAll
    static void restoreLaneSchema() throws Exception {
        try (var connection = java.sql.DriverManager.getConnection(
                    ItDatabase.dbUrl(), "uwork", "uwork");
                var statement = connection.createStatement()) {
            statement.execute("DROP PROCEDURE IF EXISTS uwork_v19_backfill_model_id");
        }
        ItDatabase.reset();
    }

    private void dropBackfillProcedure() {
        jdbc.execute("DROP PROCEDURE IF EXISTS uwork_v19_backfill_model_id");
    }

    @Test
    void backfillsCurrentConfigWithProviderPrefixAndLeavesHistoryUntouched() {
        Map<String, List<Map<String, Object>>> historyBefore = rowsOf(HISTORY);

        flyway("19").migrate();

        // 渠道目录：只改 model_id，能力标签等其余字段与目录内顺序不变；dev 现有 5 条按规则得到新 ID
        JsonNode catalog = catalogOf("chndashscope");
        assertThat(modelIds(catalog)).containsExactly(
                "dashscope/qwen3.8-flash", "dashscope/qwen4-max", "dashscope/deepseek-v4.1-flash-1017",
                "dashscope/deepseek-v4.1-flash-1214", "dashscope/MiniMax/MiniMax-M4");
        assertThat(catalog.get(0).size()).isEqualTo(3);
        assertThat(catalog.get(0).get("capabilities")).isEqualTo(
                JSON.readTree("[\"text\", \"thinking\", \"multimodal\"]"));
        assertThat(catalog.get(0).get("upstream_model_id").asText()).isEqualTo("qwen3.8-flash");
        assertThat(modelIds(catalogOf("chndeepseek"))).containsExactly("deepseek/deepseek-chat");
        // 列宽边界：加前缀后恰好 96 字符的上限内 ID 照常回填
        assertThat(modelIds(catalogOf("chnzhipu"))).containsExactly("zhipu/" + LONGEST_UPSTREAM);
        assertThat(jdbc.queryForObject("SELECT JSON_UNQUOTE(JSON_EXTRACT(model_catalog, '$[0].model_id'))"
                + " FROM business_model_channel WHERE id = 'chnzhipu'", String.class)).hasSize(96);
        assertThat(jdbc.queryForObject("SELECT model_catalog FROM business_model_channel"
                + " WHERE id = 'chnempty'", String.class)).isEqualTo("[]");

        // 覆盖层与价格表：model_id 加前缀，其余列不变
        assertThat(column("SELECT model_id FROM business_model_overlay")).containsExactlyInAnyOrder(
                "dashscope/MiniMax/MiniMax-M4", "dashscope/deepseek-v4.1-flash-1017",
                "dashscope/qwen3.8-flash", "deepseek/deepseek-chat", "zhipu/" + LONGEST_UPSTREAM);
        assertThat(jdbc.queryForList("SELECT is_available, default_level, display_name"
                + " FROM business_model_overlay WHERE model_id = 'dashscope/qwen3.8-flash'")).hasSize(1)
                .first().satisfies(row -> {
                    assertThat(row.get("is_available")).isEqualTo(true);
                    assertThat(row.get("default_level")).isEqualTo("high");
                    assertThat(row.get("display_name")).isEqualTo("通义闪速");
                });
        assertThat(column("SELECT CONCAT(id, ':', model_id, ':', provider) FROM business_model_price"
                + " ORDER BY id")).containsExactly(
                "prc000000001:dashscope/qwen3.8-flash:dashscope",
                "prc000000002:dashscope/qwen3.8-flash:dashscope",
                "prc000000003:deepseek/deepseek-chat:deepseek");
        assertThat(column("SELECT CONCAT(id, ':', provider, ':', model_id, ':', currency)"
                + " FROM business_provider_price ORDER BY id")).containsExactly(
                "ppr000000001:dashscope:dashscope/qwen3.8-flash:CNY",
                "ppr000000002:deepseek:deepseek/deepseek-chat:CNY");
        assertThat(column("SELECT CONCAT(id, ':', model_id, ':', pricing_mode) FROM business_model_time_band"
                + " ORDER BY id")).containsExactly("bnd000000001:dashscope/qwen3.8-flash:absolute");

        // 历史表逐行不变（含 pricing_snapshot JSON 内的旧模型 ID 键）
        assertThat(rowsOf(HISTORY)).isEqualTo(historyBefore);

        // 渠道与供应商一对一：唯一键落库并真实拦截重复供应商标识；存储过程不残留
        assertThat(jdbc.queryForObject("SELECT NON_UNIQUE FROM information_schema.statistics"
                + " WHERE table_schema = ? AND table_name = 'business_model_channel'"
                + " AND index_name = 'uq_model_channel_provider' AND column_name = 'provider'",
                Integer.class, DB)).isZero();
        assertThatThrownBy(() -> insertChannel("chnduplicate", "dashscope", "[]"))
                .isInstanceOf(DuplicateKeyException.class);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.routines"
                + " WHERE routine_schema = ? AND routine_name = 'uwork_v19_backfill_model_id'",
                Integer.class, DB)).isZero();
        assertThat(jdbc.queryForList("SELECT version FROM flyway_schema_history WHERE version = '19'"
                + " AND success = TRUE")).hasSize(1);
    }

    @Test
    void abortsWhenPlatformIdDiffersFromUpstreamModelId() {
        setCatalog("chndeepseek", "[{\"model_id\":\"platform-linked\","
                + "\"upstream_model_id\":\"deepseek-chat\"}]");

        assertAborted("原平台模型 ID 与 upstream_model_id 不一致 1 条：chndeepseek#platform-linked");
    }

    @ParameterizedTest
    @ValueSource(strings = {
        // 另一渠道含同一平台模型 ID
        "[{\"model_id\":\"qwen4-max\",\"upstream_model_id\":\"qwen4-max\"}]",
        // 单渠道目录内重复
        "[{\"model_id\":\"deepseek-chat\",\"upstream_model_id\":\"deepseek-chat\"},"
                + "{\"model_id\":\"deepseek-chat\",\"upstream_model_id\":\"deepseek-chat\"}]"
    })
    void abortsWhenSamePlatformIdAppearsInSeveralCatalogEntries(String catalog) {
        setCatalog("chndeepseek", catalog);

        assertAborted("同一平台模型 ID 出现在多个渠道目录");
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "business_model_overlay|INSERT INTO business_model_overlay (model_id, is_available)"
                + " VALUES ('ghost-model', 1)",
        "business_model_price|INSERT INTO business_model_price (id, model_id, provider, rate_version,"
                + " input_credits_per_ktok, output_credits_per_ktok, effective_from)"
                + " VALUES ('prc000000009', 'ghost-model', 'dashscope', 1, 1, 1, '2026-01-01 00:00:00')",
        "business_provider_price|INSERT INTO business_provider_price (id, provider, model_id, currency,"
                + " input_per_mtok, output_per_mtok, effective_from)"
                + " VALUES ('ppr000000009', 'dashscope', 'ghost-model', 'CNY', 1, 1, '2026-01-01 00:00:00')",
        "business_model_time_band|INSERT INTO business_model_time_band (id, model_id, band_start, band_end,"
                + " weekdays, pricing_mode, input_credits_per_ktok, output_credits_per_ktok, rate_version,"
                + " effective_from) VALUES ('bnd000000009', 'ghost-model', '00:00', '08:00', '[]',"
                + " 'absolute', 1, 1, 1, '2026-01-01 00:00:00')"
    })
    void abortsWhenCurrentConfigReferencesAModelMissingFromEveryCatalog(
            String table, String orphanInsert) {
        jdbc.execute(orphanInsert);

        assertAborted("当前配置表存在渠道目录之外的模型 ID 1 行：" + table + ":ghost-model");
    }

    @Test
    void abortsWhenPrefixedIdWouldExceedColumnWidth() {
        // "zhipu/" 占 6 字符：91 字符的原 ID 加前缀后 97，超过列宽 96
        setCatalog("chnzhipu", "[{\"model_id\":\"" + "m".repeat(91) + "\","
                + "\"upstream_model_id\":\"" + "m".repeat(91) + "\"}]");

        assertAborted("加供应商标识前缀后超过 96 字符 1 条：zhipu/mmm");
    }

    @Test
    void abortsWhenProviderAlreadyHasTwoChannelsBeforeTheUniqueKeyIsAdded() {
        insertChannel("chnduplicate", "dashscope", "[]");

        assertAborted("供应商标识已有多个渠道（加唯一键前须人工处理）1 个：dashscope");
    }

    @Test
    void abortsWhenPrefixingMakesTwoEntriesCollide() {
        insertChannel("chnprovider1", "a", "[{\"model_id\":\"b/c\",\"upstream_model_id\":\"b/c\"}]");
        insertChannel("chnprovider2", "a/b", "[{\"model_id\":\"c\",\"upstream_model_id\":\"c\"}]");

        assertAborted("加供应商标识前缀后平台模型 ID 冲突 1 个：a/b/c");
    }

    @Test
    void abortsWhenCatalogEntryLacksIdentifiers() {
        setCatalog("chnzhipu", "[{\"upstream_model_id\":\"x\"}]");

        assertAborted("渠道目录条目缺 model_id 或 upstream_model_id 1 条：chnzhipu#1");
    }

    /** 迁移以明细中止后：全部表逐行未变（含被判定异常的行），唯一键未加。 */
    private void assertAborted(String expectedDetail) {
        Map<String, List<Map<String, Object>>> before = rowsOf(allTables());

        assertThatThrownBy(() -> flyway("19").migrate())
                .isInstanceOf(FlywayException.class)
                .hasStackTraceContaining(expectedDetail);

        assertThat(rowsOf(allTables())).isEqualTo(before);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.statistics"
                + " WHERE table_schema = ? AND table_name = 'business_model_channel'"
                + " AND index_name = 'uq_model_channel_provider'", Integer.class, DB)).isZero();
    }

    private static List<String> allTables() {
        List<String> tables = new ArrayList<>(CURRENT_CONFIG);
        tables.addAll(HISTORY);
        return tables;
    }

    /** 旧形态数据：平台模型 ID 无供应商标识前缀；历史表带当时的模型 ID 与价格快照。 */
    private void seedLegacyShape() {
        insertChannel("chndashscope", "dashscope", DEV_CATALOG);
        insertChannel("chndeepseek", "deepseek",
                "[{\"model_id\":\"deepseek-chat\",\"upstream_model_id\":\"deepseek-chat\"}]");
        insertChannel("chnzhipu", "zhipu", "[{\"model_id\":\"" + LONGEST_UPSTREAM + "\","
                + "\"upstream_model_id\":\"" + LONGEST_UPSTREAM + "\"}]");
        insertChannel("chnempty", "moonshot", "[]");
        jdbc.update("INSERT INTO business_model_overlay (model_id, is_available, default_level, display_name)"
                + " VALUES ('qwen3.8-flash', 1, 'high', '通义闪速'),"
                + " ('deepseek-v4.1-flash-1017', 1, 'high', NULL),"
                + " ('MiniMax/MiniMax-M4', 1, 'medium', NULL),"
                + " ('deepseek-chat', 0, 'off', NULL),"
                + " (?, 1, 'medium', NULL)", LONGEST_UPSTREAM);
        jdbc.update("INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                + " effective_from) VALUES ('prc000000001', 'qwen3.8-flash', 'dashscope', 1, 1,"
                + " 1.7, 5.1, 0.17, 2.0, 0, '2026-01-01 00:00:00'),"
                + " ('prc000000002', 'qwen3.8-flash', 'dashscope', 1, 2, 1.8, 5.2, 0.18, 2.1, 0,"
                + " '2026-06-01 00:00:00'),"
                + " ('prc000000003', 'deepseek-chat', 'deepseek', 0, 1, 1.0, 2.0, 0.1, 0.1, 0,"
                + " '2026-01-01 00:00:00')");
        jdbc.update("INSERT INTO business_provider_price (id, provider, model_id, currency,"
                + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                + " effective_from) VALUES ('ppr000000001', 'dashscope', 'qwen3.8-flash', 'CNY',"
                + " 0.3, 0.6, 0.03, 0.06, '2026-01-01 00:00:00'),"
                + " ('ppr000000002', 'deepseek', 'deepseek-chat', 'CNY', 2, 8, 0.2, 2, '2026-01-01 00:00:00')");
        jdbc.update("INSERT INTO business_model_time_band (id, model_id, band_start, band_end, weekdays,"
                + " pricing_mode, input_credits_per_ktok, output_credits_per_ktok, rate_version,"
                + " effective_from) VALUES ('bnd000000001', 'qwen3.8-flash', '00:00', '08:00', '[1,7]',"
                + " 'absolute', 0.9, 2.6, 1, '2026-01-01 00:00:00')");
        String pricingSnapshot = "{\"model_id\":\"qwen3.8-flash\",\"models\":{\"qwen3.8-flash\":"
                + "{\"rate_version\":1,\"input_credits_per_ktok\":\"1.7\"}},"
                + "\"allowed_model_ids\":[\"qwen3.8-flash\",\"deepseek-chat\"]}";
        jdbc.update("INSERT INTO business_usage_record (id, reply_id, request_id, model_id, seq, source,"
                + " `precision`, non_token_items, pricing_snapshot, charged_credits)"
                + " VALUES ('usg000000001', 'reply-1', 'req-1', 'qwen3.8-flash', 1, 'model_call',"
                + " 'measured', '[]', ?, 0.5)", pricingSnapshot);
        jdbc.update("INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                + " auth_session_id, owner_type, owner_id, channel_id, model_id, upstream_model_id,"
                + " request_id, request_digest, status, usage_precision, pricing_snapshot, is_billable)"
                + " VALUES ('cal000000001', 'reply-1', 'acct00000001', 'dev000000001', 'ses000000001',"
                + " 'account', 'acct00000001', 'chndashscope', 'qwen3.8-flash', 'qwen3.8-flash',"
                + " 'req-1', REPEAT('a', 64), 'ended', 'measured', ?, 1)", pricingSnapshot);
        jdbc.update("INSERT INTO business_byok_call_record (id, reply_id, account_id, device_id,"
                + " request_id, request_digest, protocol, upstream_host, model_id, status,"
                + " usage_precision, is_stream) VALUES ('byk000000001', 'reply-2', 'acct00000001',"
                + " 'dev000000001', 'req-2', REPEAT('b', 64), 'openai', 'api.minimax.chat',"
                + " 'MiniMax/MiniMax-M4', 'ended', 'measured', 1)");
        jdbc.update("INSERT INTO business_diagnostic_event (account_id, source_device, event_type,"
                + " model_id, channel_id, finish_reason, detail_json, occurred_at)"
                + " VALUES ('acct00000001', 'dev000000001', 'param_ineffective', 'qwen3.8-flash',"
                + " 'chndashscope', 'complete', '{}', '2026-01-01 00:00:00')");
    }

    private void insertChannel(String id, String provider, String catalog) {
        jdbc.update("INSERT INTO business_model_channel (id, name, provider, api_key_cipher,"
                + " model_catalog, status) VALUES (?, ?, ?, X'01', ?, 'active')",
                id, "渠道-" + id, provider, catalog);
    }

    private void setCatalog(String channelId, String catalog) {
        jdbc.update("UPDATE business_model_channel SET model_catalog = ? WHERE id = ?", catalog, channelId);
    }

    private JsonNode catalogOf(String channelId) {
        return JSON.readTree(jdbc.queryForObject("SELECT model_catalog FROM business_model_channel"
                + " WHERE id = ?", String.class, channelId));
    }

    private static List<String> modelIds(JsonNode catalog) {
        List<String> ids = new ArrayList<>();
        catalog.forEach(entry -> ids.add(entry.get("model_id").asText()));
        return ids;
    }

    private List<String> column(String sql) {
        return jdbc.queryForList(sql, String.class);
    }

    private Map<String, List<Map<String, Object>>> rowsOf(List<String> tables) {
        Map<String, List<Map<String, Object>>> rows = new LinkedHashMap<>();
        for (String table : tables) {
            // 覆盖层以 model_id 为主键、updated_at 随行更新自动变化：按主键排序且不比对 updated_at
            boolean overlay = "business_model_overlay".equals(table);
            String columns = overlay ? "model_id, is_available, default_level, display_name" : "*";
            String key = overlay ? "model_id" : "id";
            List<Map<String, Object>> tableRows = new ArrayList<>();
            for (Map<String, Object> row : jdbc.queryForList(
                    "SELECT " + columns + " FROM " + table + " ORDER BY " + key)) {
                // VARBINARY 列取回为 byte[]，按引用比较；转十六进制后逐行按值比对
                Map<String, Object> comparable = new LinkedHashMap<>(row);
                comparable.replaceAll((column, value) ->
                        value instanceof byte[] bytes ? HexFormat.of().formatHex(bytes) : value);
                tableRows.add(comparable);
            }
            rows.put(table, tableRows);
        }
        return rows;
    }

    /** target 为 null 即迁到最新；V5 守卫沿用隔离 IT 的显式授权。 */
    private static Flyway flyway(String target) {
        var configuration = Flyway.configure()
                .dataSource(ItDatabase.dbUrl(), "uwork", "uwork")
                .placeholders(PLACEHOLDERS);
        if (target != null) {
            configuration = configuration.target(MigrationVersion.fromVersion(target));
        }
        return configuration.load();
    }
}
