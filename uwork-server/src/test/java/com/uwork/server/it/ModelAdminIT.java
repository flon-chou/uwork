package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.common.ShortId;
import com.uwork.server.modelgateway.adapter.service.ModelAdapterService;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.modelgateway.channel.service.OverlayAdminService;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 模型配置聚合、六态推导与业务默认值维护。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ModelAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ChannelRepository channels;
    @Autowired ChannelKeyCipher channelKeyCipher;
    @Autowired DevLogMailSender mailBox;
    @Autowired OverlayRepository overlays;
    @Autowired ModelAdapterService models;
    @Autowired AuditPort audit;
    @Autowired PlatformTransactionManager transactionManager;

    private String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_time_band");
        jdbc.update("DELETE FROM business_provider_price");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "model-admin-op@example.com");
    }

    @Test
    void listDerivesPendingMissingPriceAndReadyStatesWithPriceDetails() throws Exception {
        createChannelWithModel("deepseek", "deepseek-chat");

        JsonNode pending = findModel(listModels(), "deepseek-chat");
        assertThat(pending.path("state").asText()).isEqualTo("pending_config");
        assertThat(pending.path("is_available").asBoolean()).isFalse();
        assertThat(pending.path("default_level").asText()).isEqualTo("high");
        assertThat(pending.path("default_window_tokens").asInt()).isEqualTo(200_000);
        assertThat(pending.path("system_default_level").asText()).isEqualTo("high");
        assertThat(pending.path("system_default_window_ratio").isMissingNode()).isTrue();

        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.state").value("missing_price"));

        seedPrice("deepseek-chat", 1, "1.7", "5.1", "0.17", "2.0",
                Instant.parse("2026-01-01T00:00:00Z"));
        assertThat(findModel(listModels(), "deepseek-chat").path("state").asText())
                .isEqualTo("missing_price");

        seedProviderPrice("deepseek", "deepseek-chat");
        seedTimeBand();
        seedPrice("deepseek-chat", 2, "2.0", "6.0", "0.2", "2.4",
                Instant.now().plusSeconds(86400));

        JsonNode ready = findModel(listModels(), "deepseek-chat");
        assertThat(ready.path("state").asText()).isEqualTo("ready");
        assertThat(ready.path("label").asText()).isEqualTo("Deepseek-Chat");
        assertThat(ready.path("display_name").isNull()).isTrue();
        assertThat(ready.path("context_size").asLong()).isEqualTo(1_000_000);
        assertThat(ready.path("rate_version").asInt()).isEqualTo(1);
        assertThat(ready.path("min_charge_credits").asDouble()).isEqualTo(0.1);
        assertThat(ready.path("cache_in_prompt_tokens").asBoolean()).isFalse();
        assertThat(ready.path("system_default_level").asText()).isEqualTo("high");
        assertThat(ready.path("default_window_tokens").asInt()).isEqualTo(200_000);
        assertThat(ready.path("input_credits_per_ktok").asDouble()).isEqualTo(1.7);
        assertThat(ready.path("ratio").isMissingNode()).isTrue();
        assertThat(ready.path("reference_price_credits_per_ktok").asDouble()).isEqualTo(2.55);
        assertThat(ready.path("time_bands").isArray()).isTrue();
        assertThat(ready.path("upcoming_effective_from").isTextual()).isTrue();
        assertThat(ready.path("provider_costs").isArray()).isTrue();
        assertThat(ready.path("channel_ids").isArray()).isTrue();
        assertThat(ready.path("channel_ids")).hasSize(1);
    }

    @Test
    void repositoryOmittedDisplayNameUpdateKeepsExplicitOverride() {
        overlays.upsert(new OverlayDO(
                "deepseek-chat", true, "high", "运营显示名", null), true);

        overlays.upsert(new OverlayDO(
                "deepseek-chat", false, "off", null, null), false);

        OverlayDO actual = overlays.find("deepseek-chat").orElseThrow();
        assertThat(actual.isAvailable()).isFalse();
        assertThat(actual.defaultLevel()).isEqualTo("off");
        assertThat(actual.displayName()).isEqualTo("运营显示名");
        assertThat(actual.updatedAt()).isNotNull();
    }

    @Test
    void concurrentOmittedUpdateKeepsDisplayNameCommittedUnderRowLock() throws Exception {
        overlays.upsert(new OverlayDO(
                "deepseek-chat", true, "high", "旧显示名", null), true);
        CountDownLatch start = new CountDownLatch(1);
        CountDownLatch readAttempt = new CountDownLatch(1);
        OverlayRepository observed = new OverlayRepository(jdbc) {
            @Override
            public boolean ensureRow(String modelId) {
                // 建行是发布事务首个仓储调用；已有行时它也会先等待外层行锁。
                readAttempt.countDown();
                return super.ensureRow(modelId);
            }

            @Override
            public Optional<OverlayDO> find(String modelId) {
                Optional<OverlayDO> row = super.find(modelId);
                readAttempt.countDown();
                return row;
            }

            @Override
            public Optional<OverlayDO> findForUpdate(String modelId) {
                readAttempt.countDown();
                return super.findForUpdate(modelId);
            }
        };
        OverlayAdminService directService = new OverlayAdminService(observed, models, audit);
        TransactionTemplate transactions = new TransactionTemplate(transactionManager);
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            Future<OverlayDO> update = executor.submit(() -> {
                try {
                    assertThat(start.await(5, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException("等待覆盖层并发测试启动被中断", e);
                }
                return transactions.execute(status -> directService.publish(
                        "deepseek-chat", true, "high", null, false));
            });
            transactions.executeWithoutResult(status -> {
                jdbc.queryForObject(
                        "SELECT display_name FROM business_model_overlay"
                                + " WHERE model_id = ? FOR UPDATE",
                        String.class, "deepseek-chat");
                jdbc.update(
                        "UPDATE business_model_overlay SET display_name = ? WHERE model_id = ?",
                        "锁内显示名", "deepseek-chat");
                start.countDown();
                try {
                    assertThat(readAttempt.await(5, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException("等待覆盖层读取被中断", e);
                }
            });

            OverlayDO returned = update.get(10, TimeUnit.SECONDS);
            assertThat(returned.displayName()).isEqualTo("锁内显示名");
            assertThat(overlays.find("deepseek-chat").orElseThrow().displayName())
                    .isEqualTo("锁内显示名");
        } finally {
            start.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(5, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void concurrentFirstPublishCreatesMissingRowsWithoutDeadlock() throws Exception {
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);
        CountDownLatch emptyReads = new CountDownLatch(2);
        OverlayRepository observed = new OverlayRepository(jdbc) {
            @Override
            public Optional<OverlayDO> findForUpdate(String modelId) {
                Optional<OverlayDO> row = super.findForUpdate(modelId);
                if (row.isEmpty()) {
                    // 固定复现旧路径：两个事务都持有缺行间隙锁后才尝试同键插入。
                    emptyReads.countDown();
                    try {
                        assertThat(emptyReads.await(5, TimeUnit.SECONDS)).isTrue();
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new IllegalStateException("等待缺行并发读取被中断", e);
                    }
                }
                return row;
            }
        };
        OverlayAdminService directService = new OverlayAdminService(observed, models, audit);
        TransactionTemplate transactions = new TransactionTemplate(transactionManager);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<OverlayDO> first = executor.submit(() -> {
                ready.countDown();
                try {
                    assertThat(start.await(5, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException("等待缺行并发发布启动被中断", e);
                }
                return transactions.execute(status -> directService.publish(
                        "deepseek-chat", true, "high", "并发显示名", true));
            });
            Future<OverlayDO> second = executor.submit(() -> {
                ready.countDown();
                try {
                    assertThat(start.await(5, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException("等待缺行并发发布启动被中断", e);
                }
                return transactions.execute(status -> directService.publish(
                        "deepseek-chat", true, "high", "并发显示名", true));
            });
            assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
            start.countDown();

            // 两次请求均成功即证明未发生缺行插入死锁；相同请求值使最终状态确定。
            assertThat(first.get(15, TimeUnit.SECONDS))
                    .extracting(OverlayDO::modelId, OverlayDO::isAvailable,
                            OverlayDO::defaultLevel, OverlayDO::displayName)
                    .containsExactly("deepseek-chat", true, "high", "并发显示名");
            assertThat(second.get(15, TimeUnit.SECONDS))
                    .extracting(OverlayDO::modelId, OverlayDO::isAvailable,
                            OverlayDO::defaultLevel, OverlayDO::displayName)
                    .containsExactly("deepseek-chat", true, "high", "并发显示名");
            OverlayDO actual = overlays.find("deepseek-chat").orElseThrow();
            assertThat(actual.modelId()).isEqualTo("deepseek-chat");
            assertThat(actual.isAvailable()).isTrue();
            assertThat(actual.defaultLevel()).isEqualTo("high");
            assertThat(actual.displayName()).isEqualTo("并发显示名");
            assertThat(audits("admin.model.defaults.updated")).hasSize(2);
        } finally {
            start.countDown();
            emptyReads.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(5, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void displayNameOverridePersistsUntilClearedAndWritesBeforeAfterAudit() throws Exception {
        String accessToken = ItAccounts.registerUser(
                mvc, mailBox, jdbc, "model-display-viewer@example.com");

        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"display_name\":\"  运营显示名  \"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.label").value("运营显示名"))
                .andExpect(jsonPath("$.display_name").value("运营显示名"));
        assertThat(jdbc.queryForObject(
                "SELECT display_name FROM business_model_overlay WHERE model_id = ?",
                String.class, "deepseek-chat")).isEqualTo("运营显示名");
        mvc.perform(get("/api/v1/models")
                        .header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='deepseek-chat')].label").value("运营显示名"));

        // 缺省字段保持旧覆盖；空字符串清空覆盖并恢复自动命名。
        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.label").value("运营显示名"))
                .andExpect(jsonPath("$.display_name").value("运营显示名"));
        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\",\"display_name\":\"\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.label").value("Deepseek-Chat"))
                .andExpect(jsonPath("$.display_name").value(nullValue()));
        assertThat(jdbc.queryForObject(
                "SELECT display_name FROM business_model_overlay WHERE model_id = ?",
                String.class, "deepseek-chat")).isNull();
        mvc.perform(get("/api/v1/models")
                        .header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='deepseek-chat')].label")
                        .value("Deepseek-Chat"));

        List<Map<String, Object>> audits = audits("admin.model.defaults.updated");
        assertThat(audits).hasSize(3);
        JsonNode first = metadata(audits.get(0));
        assertThat(first.path("before").isMissingNode()).isTrue();
        assertThat(first.path("after").path("display_name").asText()).isEqualTo("运营显示名");
        JsonNode omitted = metadata(audits.get(1));
        assertThat(omitted.path("before").path("display_name").asText()).isEqualTo("运营显示名");
        assertThat(omitted.path("after").path("display_name").asText()).isEqualTo("运营显示名");
        JsonNode cleared = metadata(audits.get(2));
        assertThat(cleared.path("before").path("display_name").asText()).isEqualTo("运营显示名");
        assertThat(cleared.path("after").has("display_name")).isTrue();
        assertThat(cleared.path("after").path("display_name").isNull()).isTrue();
    }

    @Test
    void displayNameRejectsNonTextualOverlongAndControlCharacters() throws Exception {
        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"display_name\":\"合法显示名\"}"))
                .andExpect(status().isOk());

        for (String displayName : List.of("null", "123", "\"" + "名".repeat(97) + "\"",
                "\"含\\n换行\"")) {
            mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"is_available\":true,\"default_level\":\"high\","
                                    + "\"display_name\":" + displayName + "}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        }
        assertThat(jdbc.queryForObject(
                "SELECT display_name FROM business_model_overlay WHERE model_id = ?",
                String.class, "deepseek-chat")).isEqualTo("合法显示名");
        assertThat(audits("admin.model.defaults.updated")).hasSize(1);

        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"display_name\":\"  " + "名".repeat(96) + "  \"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.display_name").value("名".repeat(96)));
    }

    @Test
    void defaultsRejectTechnicalFields() throws Exception {
        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"default_window_ratio\":0.7,\"level_map\":{}}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
    }

    @Test
    void defaultsRejectRemovedWindowRatioAndUnsupportedLevel() throws Exception {
        // default_window_ratio 已删除：进入未知字段拒绝分支，detail 必须点名旧字段（§6.9）。
        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"default_window_ratio\":0.7}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                .andExpect(jsonPath("$.detail").value(containsString("default_window_ratio")));
        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"low\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
    }

    @Test
    void listDerivesMissingMetadataMissingChannelAndDisabledInOrder() throws Exception {
        createChannelWithModel("company-private", "custom-model");
        mvc.perform(put("/api/v1/admin/models/custom-model/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"off\"}"))
                .andExpect(status().isOk());
        assertThat(findModel(listModels(), "custom-model").path("state").asText())
                .isEqualTo("missing_metadata");

        mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\"}"))
                .andExpect(status().isOk());
        assertThat(findModel(listModels(), "deepseek-chat").path("state").asText())
                .isEqualTo("missing_channel");

        mvc.perform(put("/api/v1/admin/models/custom-model/defaults")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":false,\"default_level\":\"off\"}"))
                .andExpect(status().isOk());
        assertThat(findModel(listModels(), "custom-model").path("state").asText())
                .isEqualTo("disabled");
    }

    private List<Map<String, Object>> audits(String action) {
        return jdbc.queryForList(
                "SELECT actor_type, actor_id, subject_type, subject_id, outcome, metadata"
                        + " FROM system_audit_event WHERE action = ? ORDER BY occurred_at, id",
                action);
    }

    private static JsonNode metadata(Map<String, Object> audit) {
        return JSON.readTree(String.valueOf(audit.get("metadata")));
    }

    private JsonNode listModels() throws Exception {
        MvcResult result = mvc.perform(get("/api/v1/admin/models")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private static JsonNode findModel(JsonNode models, String modelId) {
        for (JsonNode model : models) {
            if (modelId.equals(model.path("model_id").asText())) {
                return model;
            }
        }
        throw new AssertionError("模型不存在：" + modelId);
    }

    private void createChannelWithModel(String provider, String modelId) {
        channels.insert(new ChannelDO(
                ShortId.next(), "测试渠道", provider, null, null,
                channelKeyCipher.encrypt("sk-it"),
                "[{\"model_id\":\"" + modelId + "\",\"upstream_model_id\":\"" + modelId + "\"}]",
                "active", null, null, null, null, null));
    }

    private void seedPrice(String modelId, int version, String input, String output,
            String cacheRead, String cacheWrite, Instant effectiveFrom) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES (?, ?, 'deepseek', 0, ?, ?, ?, ?, ?, 0.1, ?)",
                ShortId.next(), modelId, version, new BigDecimal(input), new BigDecimal(output),
                new BigDecimal(cacheRead), new BigDecimal(cacheWrite),
                java.sql.Timestamp.from(effectiveFrom));
    }

    private void seedProviderPrice(String provider, String modelId) {
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES (?, ?, ?, 'CNY', 1, 2, 0.1, 1.2,"
                        + " '2026-01-01 00:00:00')",
                ShortId.next(), provider, modelId);
    }

    private void seedTimeBand() {
        jdbc.update(
                "INSERT INTO business_model_time_band (id, model_id, band_start, band_end, weekdays,"
                        + " pricing_mode, multiplier, rate_version, effective_from, status)"
                        + " VALUES (?, 'deepseek-chat', '00:00', '08:00', '[]', 'multiplier',"
                        + " 0.5, 1, '2026-01-01 00:00:00', 'active')",
                ShortId.next());
    }
}
