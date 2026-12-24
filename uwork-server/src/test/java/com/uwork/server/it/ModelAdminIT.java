package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.common.AuditPort;
import com.uwork.server.it.support.PriceSeed;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.common.ShortId;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.modelgateway.channel.service.OverlayAdminService;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.math.BigDecimal;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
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
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 模型配置聚合、六态推导与业务默认值维护。
 * 按模型寻址的默认设置用例走 RANDOM_PORT＋JDK HttpClient：查询参数的 URI 解码由容器完成，MockMvc 覆盖不到。
 */
@Tag("it")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@AutoConfigureMockMvc
class ModelAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final HttpClient CLIENT = HttpClient.newHttpClient();

    @LocalServerPort int port;

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ChannelRepository channels;
    @Autowired ChannelKeyCipher channelKeyCipher;
    @Autowired DevLogMailSender mailBox;
    @Autowired OverlayRepository overlays;
    @Autowired AuditPort audit;
    @Autowired PlatformTransactionManager transactionManager;
    @Autowired com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService syncSnapshotsService;

    private String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        com.uwork.server.it.support.PriceSeed.clear(jdbc);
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
        PriceSeed.seedChatDescriptor(jdbc, "deepseek-chat");

        JsonNode pending = findModel(listModels(), "deepseek-chat");
        assertThat(pending.path("state").asText()).isEqualTo("pending_config");
        assertThat(pending.path("is_available").asBoolean()).isFalse();
        // 无覆盖层：有效默认档按快照支持档位推导（含 high → high）
        assertThat(pending.path("default_level").asText()).isEqualTo("high");
        assertThat(pending.has("context_size")).isFalse();
        assertThat(pending.has("supported_levels")).isFalse();
        assertThat(pending.has("default_window_tokens")).isFalse();
        assertThat(pending.has("system_default_level")).isFalse();

        mvc.perform(putDefaults("deepseek-chat")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.state").value("missing_price"));

        // 仅有原价版本、未填系数（无平台价版本）→ missing_coefficient 告警态
        PriceSeed.seedProviderAllPriced(jdbc, "deepseek-chat", 1, "CNY", "每百万tokens",
                "1", "2", "0.1", "1.2", null);
        assertThat(findModel(listModels(), "deepseek-chat").path("state").asText())
                .isEqualTo("missing_coefficient");

        // 原价维度未补齐 → price_incomplete 告警态
        PriceSeed.seedProviderVersion(jdbc, "deepseek-chat", 1, "CNY", "每百万tokens",
                "priced", "1", "priced", "0.1", "priced", "1.2", "missing", null, null);
        PriceSeed.seedModelVersion(jdbc, "deepseek-chat", 1, "1", "1000",
                "1700", "170", "2000", "5100", null, "0.1",
                Instant.parse("2026-01-01T00:00:00Z"), null);
        assertThat(findModel(listModels(), "deepseek-chat").path("state").asText())
                .isEqualTo("price_incomplete");

        // 补齐原价维度 → ready；加忙闲时段与未来生效版本（不影响当前生效版本）
        PriceSeed.seedFullVersion(jdbc, "deepseek-chat", 1, "1.7", "5.1", "0.17", "2.0", "0.1",
                Instant.parse("2026-01-01T00:00:00Z"));
        PriceSeed.seedBand(jdbc, "deepseek-chat", 1, "idle", "00:00", "08:00", "[]",
                "0.85", "2.55", "0.085", "1");
        PriceSeed.seedFullVersion(jdbc, "deepseek-chat", 2, "2.0", "6.0", "0.2", "2.4", "0.1",
                Instant.now().plusSeconds(86400));
        PriceSeed.seedBand(jdbc, "deepseek-chat", 2, "idle", "00:00", "08:00", "[]",
                "1.0", "3.0", "0.1", "1.2");

        JsonNode ready = findModel(listModels(), "deepseek-chat");
        assertThat(ready.path("state").asText()).isEqualTo("ready");
        assertThat(ready.path("label").asText()).isEqualTo("Deepseek-Chat");
        assertThat(ready.path("display_name").isNull()).isTrue();
        assertThat(ready.path("rate_version").asInt()).isEqualTo(1);
        assertThat(ready.path("coefficient").decimalValue()).isEqualByComparingTo("1");
        assertThat(ready.path("min_charge_credits").asDouble()).isEqualTo(0.1);
        assertThat(ready.path("input_uncached_credits_per_mtok").asDouble()).isEqualTo(1700.0);
        assertThat(ready.path("output_credits_per_mtok").asDouble()).isEqualTo(5100.0);
        assertThat(ready.path("reference_price_credits_per_mtok").isMissingNode()).isTrue();
        // 原价视图取最新版本（供运营编辑下一版本）；平台价视图取当前生效版本
        assertThat(ready.path("provider_price").path("rate_version").asInt()).isEqualTo(2);
        assertThat(ready.path("provider_price").path("currency").asText()).isEqualTo("USD");
        assertThat(ready.path("provider_price").path("input_uncached_price").asDouble()).isEqualTo(2.0);
        assertThat(ready.path("provider_price").path("time_bands").isArray()).isTrue();
        assertThat(ready.path("provider_price").path("time_bands")).hasSize(1);
        assertThat(ready.path("upcoming_effective_from").isTextual()).isTrue();
        assertThat(ready.path("channel_ids").isArray()).isTrue();
        assertThat(ready.path("channel_ids")).hasSize(1);
    }

    @Test
    void repositoryOmittedDisplayNameUpdateKeepsExplicitOverride() {
        overlays.ensureRowForUpdate("deepseek-chat");
        overlays.updateDefaults("deepseek-chat", true, "high");
        overlays.updateDisplayName("deepseek-chat", "运营显示名");

        overlays.updateDefaults("deepseek-chat", false, "low");

        OverlayDO actual = overlays.find("deepseek-chat").orElseThrow();
        assertThat(actual.isAvailable()).isFalse();
        assertThat(actual.defaultLevel()).isEqualTo("low");
        assertThat(actual.displayName()).isEqualTo("运营显示名");
        assertThat(actual.updatedAt()).isNotNull();
    }

    @Test
    void concurrentExistingRowPublishesWithoutDeadlock() throws Exception {
        assertConcurrentPublishesWithoutDeadlock(true);
    }

    @Test
    void concurrentExplicitAndOmittedPublishesKeepExplicitDisplayName() throws Exception {
        TransactionTemplate transactions = new TransactionTemplate(transactionManager);
        OverlayAdminService explicitService = new OverlayAdminService(overlays, audit, syncSnapshotsService);
        for (int round = 1; round <= 3; round++) {
            String modelId = "deepseek-chat-explicit-" + round;
            seedThinkingLevels(modelId);
            overlays.ensureRowForUpdate(modelId);
            overlays.updateDefaults(modelId, true, "high");
            overlays.updateDisplayName(modelId, "旧显示名");
            CountDownLatch omittedRead = new CountDownLatch(1);
            CountDownLatch allowOmittedWrite = new CountDownLatch(1);
            OverlayRepository observed = new OverlayRepository(jdbc) {
                @Override
                public void ensureRowForUpdate(String modelId) {
                    // 缺省事务已进入持锁读之前，确保与显式修改事务真实重叠。
                    omittedRead.countDown();
                    await(allowOmittedWrite, "等待显式显示名事务提交");
                    super.ensureRowForUpdate(modelId);
                }
            };
            OverlayAdminService omittedService = new OverlayAdminService(observed, audit, syncSnapshotsService);
            ExecutorService executor = Executors.newSingleThreadExecutor();
            try {
                Future<OverlayDO> omitted = executor.submit(() -> transactions.execute(
                        status -> omittedService.publish(modelId, false, "low", null, false)));
                await(omittedRead, "等待缺省发布到达持锁读");

                OverlayDO explicit = transactions.execute(status -> explicitService.publish(
                        modelId, true, "high", "显式显示名", true));
                allowOmittedWrite.countDown();
                OverlayDO returned = omitted.get(15, TimeUnit.SECONDS);

                assertThat(explicit.displayName()).isEqualTo("显式显示名");
                assertThat(returned.displayName()).as("第 %d 轮缺省发布返回值", round)
                        .isEqualTo("显式显示名");
                assertThat(returned.isAvailable()).isFalse();
                assertThat(returned.defaultLevel()).isEqualTo("low");
                assertThat(overlays.find(modelId).orElseThrow().displayName())
                        .isEqualTo("显式显示名");

                List<Map<String, Object>> modelAudits = audits("admin.model.defaults.updated").stream()
                        .filter(audit -> modelId.equals(audit.get("subject_id")))
                        .toList();
                assertThat(modelAudits).as("第 %d 轮审计条数", round).hasSize(2);
                JsonNode explicitAudit = metadata(modelAudits.get(0));
                assertThat(explicitAudit.path("before").path("display_name").asText())
                        .isEqualTo("旧显示名");
                assertThat(explicitAudit.path("after").path("display_name").asText())
                        .isEqualTo("显式显示名");
                JsonNode omittedAudit = metadata(modelAudits.get(1));
                assertThat(omittedAudit.path("before").path("is_available").asBoolean()).isTrue();
                assertThat(omittedAudit.path("before").path("default_level").asText()).isEqualTo("high");
                assertThat(omittedAudit.path("before").path("display_name").asText())
                        .isEqualTo("显式显示名");
                assertThat(omittedAudit.path("after").path("is_available").asBoolean()).isFalse();
                assertThat(omittedAudit.path("after").path("default_level").asText()).isEqualTo("low");
                assertThat(omittedAudit.path("after").path("display_name").asText())
                        .isEqualTo("显式显示名");
            } finally {
                allowOmittedWrite.countDown();
                executor.shutdownNow();
                assertThat(executor.awaitTermination(5, TimeUnit.SECONDS)).isTrue();
            }
        }
    }

    @Test
    void concurrentFirstPublishCreatesMissingRowsWithoutDeadlock() throws Exception {
        assertConcurrentPublishesWithoutDeadlock(false);
    }

    @Test
    void displayNameOverridePersistsUntilClearedAndWritesBeforeAfterAudit() throws Exception {
        createChannelWithModel("deepseek", "deepseek-chat");
        String accessToken = ItAccounts.registerUser(
                mvc, mailBox, jdbc, "model-display-viewer@example.com");

        mvc.perform(putDefaults("deepseek-chat")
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
        mvc.perform(putDefaults("deepseek-chat")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.label").value("运营显示名"))
                .andExpect(jsonPath("$.display_name").value("运营显示名"));
        mvc.perform(putDefaults("deepseek-chat")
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
        assertThat(first.path("before").path("is_available").asBoolean()).isFalse();
        assertThat(first.path("before").path("default_level").isNull()).isTrue();
        assertThat(first.path("before").has("display_name")).isTrue();
        assertThat(first.path("before").path("display_name").isNull()).isTrue();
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
        createChannelWithModel("deepseek", "deepseek-chat");
        mvc.perform(putDefaults("deepseek-chat")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"display_name\":\"合法显示名\"}"))
                .andExpect(status().isOk());

        for (String displayName : List.of("null", "123", "\"" + "名".repeat(97) + "\"",
                "\"含\\n换行\"")) {
            mvc.perform(putDefaults("deepseek-chat")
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

        mvc.perform(putDefaults("deepseek-chat")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"display_name\":\"  " + "名".repeat(96) + "  \"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.display_name").value("名".repeat(96)));
    }

    @Test
    void defaultsRejectTechnicalFields() throws Exception {
        mvc.perform(putDefaults("deepseek-chat")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"default_window_ratio\":0.7,\"level_map\":{}}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
    }

    @Test
    void futureOnlyEffectivePriceIsMissingPriceNotMissingCoefficient() throws Exception {
        createChannelWithModel("deepseek", "future-model");
        PriceSeed.seedChatDescriptor(jdbc, "future-model");
        mvc.perform(putDefaults("future-model")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\"}"))
                .andExpect(status().isOk());
        PriceSeed.seedFullVersion(jdbc, "future-model", 1, "1.7", "5.1", "0.17", "2.0", "0.1",
                Instant.now().plusSeconds(3600));

        JsonNode view = findModel(listModels(), "future-model");
        assertThat(view.path("state").asText()).isEqualTo("missing_price");
        assertThat(view.path("state").asText()).isNotEqualTo("missing_coefficient");
        assertThat(view.path("coefficient").isNull()).isTrue();
    }

    @Test
    void defaultsRejectRemovedWindowRatioAndAcceptPlatformLevel() throws Exception {
        // default_window_ratio 已删除：进入未知字段拒绝分支，detail 必须点名旧字段（§6.9）。
        mvc.perform(putDefaults("deepseek-chat")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\","
                                + "\"default_window_ratio\":0.7}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                .andExpect(jsonPath("$.detail").value(containsString("default_window_ratio")));
        createChannelWithModel("deepseek", "deepseek-chat");
        mvc.perform(putDefaults("deepseek-chat")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"low\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.default_level").value("low"));
    }

    @Test
    void listDerivesReadyWithoutMetadataMissingChannelAndDisabledInOrder() throws Exception {
        createChannelWithModel("company-private", "custom-model");
        PriceSeed.seedChatDescriptor(jdbc, "custom-model");
        mvc.perform(putDefaults("custom-model")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"low\"}"))
                .andExpect(status().isOk());
        PriceSeed.seedFullVersion(jdbc, "custom-model", 1, "1.7", "5.1", "0.17", "2.0", "0.1",
                Instant.parse("2026-01-01T00:00:00Z"));
        assertThat(findModel(listModels(), "custom-model").path("state").asText())
                .isEqualTo("ready");

        createChannelWithModel("deepseek", "deepseek-chat");
        mvc.perform(putDefaults("deepseek-chat")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":true,\"default_level\":\"high\"}"))
                .andExpect(status().isOk());
        // 渠道停用（模型仍在渠道目录、无启用渠道）→ 缺渠道；目录成员只认渠道目录，覆盖层不单独成行
        jdbc.update("UPDATE business_model_channel SET status = 'disabled' WHERE provider = ?", "deepseek");
        assertThat(findModel(listModels(), "deepseek-chat").path("state").asText())
                .isEqualTo("missing_channel");

        mvc.perform(putDefaults("custom-model")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_available\":false,\"default_level\":\"low\"}"))
                .andExpect(status().isOk());
        assertThat(findModel(listModels(), "custom-model").path("state").asText())
                .isEqualTo("disabled");
    }

    // —— 以下默认设置寻址用例走真实嵌入式容器（US-PLT-06：含斜杠 ID 完整寻址、缺失/空白 400、旧路径不再生效）——

    // 末例是平台模型 ID「供应商/上游 ID」的常见形态：上游 ID 自带斜杠、点号与冒号，须整体原样寻址。
    @ParameterizedTest
    @ValueSource(strings = {
        "deepseek-chat",
        "MiniMax/MiniMax-M4",
        "dashscope/MiniMax/MiniMax-M4",
        "openrouter/anthropic/claude-sonnet-4.5:thinking"
    })
    void defaultsAddressedByQueryParamSurvivesRealContainerDecoding(String modelId) throws Exception {
        createChannelWithModel("dashscope", modelId);

        HttpResponse<String> saved = http("PUT", defaultsPath(modelId),
                "{\"is_available\":true,\"default_level\":\"high\",\"display_name\":\"运营显示名\"}");

        assertThat(saved.statusCode()).isEqualTo(200);
        JsonNode view = JSON.readTree(saved.body());
        assertThat(view.path("model_id").asText()).isEqualTo(modelId);
        assertThat(view.path("is_available").asBoolean()).isTrue();
        assertThat(view.path("default_level").asText()).isEqualTo("high");
        assertThat(view.path("display_name").asText()).isEqualTo("运营显示名");
        assertThat(jdbc.queryForMap(
                "SELECT default_level, display_name FROM business_model_overlay WHERE model_id = ?",
                modelId))
                .containsEntry("default_level", "high")
                .containsEntry("display_name", "运营显示名");
        assertThat(jdbc.queryForObject(
                "SELECT is_available FROM business_model_overlay WHERE model_id = ?",
                Boolean.class, modelId))
                .isTrue();
        List<Map<String, Object>> audits = audits("admin.model.defaults.updated");
        assertThat(audits).hasSize(1);
        assertThat(audits.get(0)).containsEntry("subject_id", modelId);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "model_id=", "model_id=%20", "model_id=%09"})
    void missingOrBlankModelIdReturns400ProblemDetailWithoutWritingDefaults(String rawQuery)
            throws Exception {
        createChannelWithModel("deepseek", "deepseek-chat");
        String path = "/api/v1/admin/models/defaults" + (rawQuery.isEmpty() ? "" : "?" + rawQuery);

        HttpResponse<String> response = http("PUT", path,
                "{\"is_available\":true,\"default_level\":\"high\"}");

        assertThat(response.statusCode()).isEqualTo(400);
        JsonNode problem = JSON.readTree(response.body());
        assertThat(problem.path("status").asInt()).isEqualTo(400);
        assertThat(problem.path("detail").asText()).isEqualTo("model_id 必须是非空字符串");
        assertThat(problem.path("trace_id").asText()).isNotBlank();
        assertThat(overlayCount()).isZero();
        assertThat(audits("admin.model.defaults.updated")).isEmpty();
    }

    @Test
    void unknownModelIdReturns404WithExistingCodeAndWritesNothing() throws Exception {
        createChannelWithModel("deepseek", "deepseek-chat");

        HttpResponse<String> response = http("PUT", defaultsPath("no-such-model"),
                "{\"is_available\":true,\"default_level\":\"high\"}");

        assertThat(response.statusCode()).isEqualTo(404);
        JsonNode problem = JSON.readTree(response.body());
        assertThat(problem.path("code").asText()).isEqualTo("GATEWAY_MODEL_NOT_FOUND");
        assertThat(problem.path("trace_id").asText()).isNotBlank();
        assertThat(overlayCount()).isZero();
        assertThat(audits("admin.model.defaults.updated")).isEmpty();
    }

    @Test
    void modelIdInBodyIsStillRejectedAsUnregisteredField() throws Exception {
        createChannelWithModel("deepseek", "deepseek-chat");

        HttpResponse<String> response = http("PUT", defaultsPath("deepseek-chat"),
                "{\"is_available\":true,\"default_level\":\"high\",\"model_id\":\"other-model\"}");

        assertThat(response.statusCode()).isEqualTo(400);
        JsonNode problem = JSON.readTree(response.body());
        assertThat(problem.path("code").asText()).isEqualTo("GATEWAY_PARAM_REJECTED");
        assertThat(problem.path("detail").asText()).contains("model_id");
        assertThat(overlayCount()).isZero();
        assertThat(audits("admin.model.defaults.updated")).isEmpty();
    }

    @Test
    void retiredPathAddressingNoLongerSucceeds() throws Exception {
        createChannelWithModel("dashscope", "deepseek-chat");
        createChannelWithModel("dashscope", "MiniMax/MiniMax-M4");
        String encodedSlash = URLEncoder.encode("MiniMax/MiniMax-M4", StandardCharsets.UTF_8);
        String body = "{\"is_available\":true,\"default_level\":\"high\"}";

        // 含编码斜杠的旧路径形态只约束「不再生效」：拒绝层（容器）不在断言范围内，
        // 实际状态码与响应体类型写入测试输出，供复测记录。
        HttpResponse<String> rejectedBeforeRouting = http("PUT",
                "/api/v1/admin/models/" + encodedSlash + "/defaults", body);
        String contentType = rejectedBeforeRouting.headers().firstValue("Content-Type").orElse("（无）");
        System.out.printf("旧路径形态（含编码斜杠）PUT → HTTP %d，Content-Type=%s%n",
                rejectedBeforeRouting.statusCode(), contentType);
        assertThat(rejectedBeforeRouting.statusCode() / 100).isNotEqualTo(2);

        // 无斜杠的旧路径形态落在路由层：映射已删，须为带 trace_id 的 404 标准错误体。
        HttpResponse<String> unrouted = http("PUT", "/api/v1/admin/models/deepseek-chat/defaults", body);
        assertThat(unrouted.statusCode()).isEqualTo(404);
        assertThat(unrouted.headers().firstValue("Content-Type").orElse(""))
                .startsWith("application/problem+json");
        JsonNode problem = JSON.readTree(unrouted.body());
        assertThat(problem.path("status").asInt()).isEqualTo(404);
        assertThat(problem.path("detail").asText()).isNotBlank();
        assertThat(problem.path("trace_id").asText()).isNotBlank();

        assertThat(overlayCount()).isZero();
        assertThat(audits("admin.model.defaults.updated")).isEmpty();
    }

    private void assertConcurrentPublishesWithoutDeadlock(boolean existingRow) throws Exception {
        TransactionTemplate transactions = new TransactionTemplate(transactionManager);
        for (int round = 1; round <= 3; round++) {
            String modelId = "deepseek-chat-concurrent-"
                    + (existingRow ? "existing-" : "missing-") + round;
            seedThinkingLevels(modelId);
            if (existingRow) {
                overlays.ensureRowForUpdate(modelId);
                overlays.updateDefaults(modelId, false, "low");
                overlays.updateDisplayName(modelId, "已有显示名");
            }
            CountDownLatch ready = new CountDownLatch(2);
            CountDownLatch start = new CountDownLatch(1);
            CountDownLatch writesReady = new CountDownLatch(2);
            OverlayRepository observed = new OverlayRepository(jdbc) {
                @Override
                public void ensureRowForUpdate(String modelId) {
                    // 屏障位于原子建行/取锁之前：两事务均未持覆盖行锁。
                    writesReady.countDown();
                    await(writesReady, "等待两个发布事务到达原子取锁点");
                    super.ensureRowForUpdate(modelId);
                }
            };
            OverlayAdminService directService = new OverlayAdminService(observed, audit, syncSnapshotsService);
            ExecutorService executor = Executors.newFixedThreadPool(2);
            try {
                Future<OverlayDO> first = executor.submit(() -> {
                    ready.countDown();
                    await(start, "等待并发发布启动");
                    return transactions.execute(status -> directService.publish(
                            modelId, true, "high", "并发显示名", true));
                });
                Future<OverlayDO> second = executor.submit(() -> {
                    ready.countDown();
                    await(start, "等待并发发布启动");
                    return transactions.execute(status -> directService.publish(
                            modelId, true, "high", "并发显示名", true));
                });
                await(ready, "等待两个发布线程就绪");
                start.countDown();

                // 每轮都单独等待两个真实事务提交；任何死锁都会让对应 Future 失败。
                assertThat(first.get(15, TimeUnit.SECONDS))
                        .as("第 %d 轮首次发布", round)
                        .extracting(OverlayDO::modelId, OverlayDO::isAvailable,
                                OverlayDO::defaultLevel, OverlayDO::displayName)
                        .containsExactly(modelId, true, "high", "并发显示名");
                assertThat(second.get(15, TimeUnit.SECONDS))
                        .as("第 %d 轮第二次发布", round)
                        .extracting(OverlayDO::modelId, OverlayDO::isAvailable,
                                OverlayDO::defaultLevel, OverlayDO::displayName)
                        .containsExactly(modelId, true, "high", "并发显示名");
                assertThat(overlays.find(modelId).orElseThrow())
                        .as("第 %d 轮数据库实际行", round)
                        .extracting(OverlayDO::modelId, OverlayDO::isAvailable,
                                OverlayDO::defaultLevel, OverlayDO::displayName)
                        .containsExactly(modelId, true, "high", "并发显示名");
                assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event"
                                + " WHERE action = ? AND subject_id = ?",
                        Integer.class, "admin.model.defaults.updated", modelId))
                        .as("第 %d 轮审计条数", round)
                        .isEqualTo(2);
            } finally {
                start.countDown();
                writesReady.countDown();
                executor.shutdownNow();
                assertThat(executor.awaitTermination(5, TimeUnit.SECONDS)).isTrue();
            }
        }
    }

    private static void await(CountDownLatch latch, String message) {
        try {
            assertThat(latch.await(5, TimeUnit.SECONDS)).as(message).isTrue();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(message + "被中断", e);
        }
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

    private Integer overlayCount() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM business_model_overlay", Integer.class);
    }

    /** 默认设置按平台模型 ID 寻址的完整路径：model_id 走查询参数并按 UTF-8 编码。 */
    private static String defaultsPath(String modelId) {
        return "/api/v1/admin/models/defaults?model_id="
                + URLEncoder.encode(modelId, StandardCharsets.UTF_8);
    }

    private MockHttpServletRequestBuilder putDefaults(String modelId) {
        return put("/api/v1/admin/models/defaults").queryParam("model_id", modelId);
    }

    /** 经真实嵌入式容器收发，URI 解码由容器完成；operator 令牌与既有用例同走 Authorization 头。 */
    private HttpResponse<String> http(String method, String pathAndQuery, String jsonBody)
            throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(
                        URI.create("http://127.0.0.1:" + port + pathAndQuery))
                .header("Authorization", ItAccounts.bearer(operatorToken));
        if (jsonBody == null) {
            request.method(method, HttpRequest.BodyPublishers.noBody());
        } else {
            request.header("Content-Type", "application/json")
                    .method(method, HttpRequest.BodyPublishers.ofString(jsonBody));
        }
        return CLIENT.send(request.build(), HttpResponse.BodyHandlers.ofString());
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

    /** 直插库夹具（model_id 沿用给定字面量）；渠道与供应商一对一，同一供应商的模型追加进同一份目录。 */
    private void seedThinkingLevels(String modelId) {
        // 目录档位：支持五档（快照预置）；默认档不设，按回落规则推导（含 high → high）
        jdbc.update("INSERT INTO business_model_sync_snapshot (model_id,upstream_model_id,thinking_levels,"
                + "request_modality,response_modality,features,prices_raw,synced_at)"
                + " VALUES (?,?,?,'[]','[]','[]','[]',CURRENT_TIMESTAMP(6))"
                + " ON DUPLICATE KEY UPDATE thinking_levels=VALUES(thinking_levels)",
                modelId, modelId, "[\"low\",\"medium\",\"high\",\"xhigh\",\"max\"]");
    }

    private void createChannelWithModel(String provider, String modelId) {
        seedThinkingLevels(modelId);
        String entry = "{\"model_id\":\"" + modelId + "\",\"upstream_model_id\":\"" + modelId + "\"}";
        int appended = jdbc.update(
                "UPDATE business_model_channel SET model_catalog = JSON_ARRAY_APPEND(model_catalog, '$',"
                        + " CAST(? AS JSON)) WHERE provider = ?",
                entry, provider);
        if (appended == 0) {
            channels.insert(new ChannelDO(
                    ShortId.next(), "测试渠道", provider, null, null,
                    channelKeyCipher.encrypt("sk-it"), "[" + entry + "]",
                    "active", null, null, null, null, null));
        }
    }

}
