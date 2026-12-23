package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.modelgateway.adapter.model.ChannelAdapterDefinition;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 阶段 4 思考档位：上游字段/文档预置来源、目录下发、运营覆盖、重新同步差异、覆盖层默认档可空（US-PLT-05/06）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ThinkingLevelIT extends ItBase {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ChannelKeyCipher cipher;
    @Autowired ObjectMapper json;
    @MockitoSpyBean ChannelAdapterService adapters;
    final AtomicReference<String> deepseekBody = new AtomicReference<>();
    final AtomicReference<String> dashscopeBody = new AtomicReference<>();
    final AtomicReference<String> compatBody = new AtomicReference<>();
    HttpServer upstream;
    String token;
    static final String DEEPSEEK_MODEL = "deepseek/deepseek-v4.1";

    @BeforeEach
    void setup() throws Exception {
        assertThat(ItDatabase.laneDbName()).matches("uwork_cloud_it|uwork_e2e_[a-z0-9_]+|uwork_poc_[a-z0-9_]+");
        assertThat(jdbc.queryForObject("SELECT DATABASE()", String.class)).isEqualTo(ItDatabase.laneDbName());
        jdbc.update("DELETE FROM business_model_sync_diff");
        jdbc.update("DELETE FROM business_model_sync_snapshot");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_overlay");
        token = ItAccounts.bearer(GatewayProvision.bootstrapOperator(mvc, jdbc));
        deepseekBody.set("{\"data\":[{\"id\":\"deepseek-v4.1\",\"context_window\":128000,"
                + "\"max_output_tokens\":8192,\"input_modalities\":[\"text\"],\"output_modalities\":[\"text\"],"
                + "\"effort\":{\"supported_levels\":[\"low\",\"high\",\"max\"],\"default_level\":\"high\"}}]}");
        dashscopeBody.set("{\"output\":{\"total\":1,\"models\":[{\"model\":\"deepseek-v4.1-flash-1017\","
                + "\"capabilities\":[\"TG\",\"Reasoning\"],\"model_info\":{}}]}}");
        compatBody.set("{\"data\":[{\"id\":\"kimi-k3.1-pro\"}]}");
        upstream = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        upstream.createContext("/api/v1/models", exchange -> {
            byte[] bytes = dashscopeBody.get().getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        upstream.createContext("/deepseek/models", exchange -> {
            byte[] bytes = deepseekBody.get().getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        upstream.createContext("/v1/models", exchange -> {
            byte[] bytes = compatBody.get().getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        upstream.start();
        ChannelAdapterDefinition registered = new ChannelAdapterService(json).find("deepseek").orElseThrow();
        doReturn(Optional.of(new ChannelAdapterDefinition(registered.provider(), registered.label(),
                registered.baseUrl(), registered.protocol(), registered.maxRetries(), registered.timeoutMs(),
                "http://127.0.0.1:" + upstream.getAddress().getPort() + "/deepseek/models", null, null)))
                .when(adapters).find("deepseek");
        ChannelAdapterDefinition dashscope = new ChannelAdapterService(json).find("dashscope").orElseThrow();
        doReturn(Optional.of(new ChannelAdapterDefinition(dashscope.provider(), dashscope.label(),
                dashscope.baseUrl(), dashscope.protocol(), dashscope.maxRetries(), dashscope.timeoutMs(),
                "http://127.0.0.1:" + upstream.getAddress().getPort() + "/api/v1/models", null, null)))
                .when(adapters).find("dashscope");
        jdbc.update("INSERT INTO business_model_channel (id,name,provider,api_key_cipher,model_catalog)"
                + " VALUES (?,?,?,?,?)", "ds-doc", "ds-doc", "deepseek", cipher.encrypt("sk-fixture"), "[]");
        jdbc.update("INSERT INTO business_model_channel (id,name,provider,api_key_cipher,model_catalog)"
                + " VALUES (?,?,?,?,?)", "ds-native", "ds-native", "dashscope", cipher.encrypt("sk-fixture"), "[]");
        jdbc.update("INSERT INTO business_model_channel (id,name,provider,custom_base_url,custom_protocol,"
                + "api_key_cipher,model_catalog) VALUES (?,?,?,?,?,?,?)", "ds-compat", "ds-compat", "moonshot",
                "http://127.0.0.1:" + upstream.getAddress().getPort() + "/v1/", "openai",
                cipher.encrypt("sk-fixture"), "[]");
    }

    @AfterEach
    void teardown() {
        if (upstream != null) upstream.stop(0);
    }

    @Test
    void upstreamLevelsFlowThroughCatalogOverridesResyncAndOverlayDefaults() throws Exception {
        mvc.perform(post("/api/v1/admin/channels/ds-doc/models").header("Authorization", token)
                .contentType("application/json").content("{\"models\":[{\"upstream_model_id\":\"deepseek-v4.1\"}]}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.added").value(1));

        assertThat(jdbc.queryForObject("SELECT thinking_levels FROM business_model_sync_snapshot WHERE model_id=?",
                String.class, DEEPSEEK_MODEL)).isEqualTo("[\"low\", \"high\", \"max\"]");
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_sync_snapshot WHERE model_id=?",
                String.class, DEEPSEEK_MODEL)).isEqualTo("high");
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].thinking_levels[0]").value("low"))
                .andExpect(jsonPath("$[0].thinking_levels[2]").value("max"))
                .andExpect(jsonPath("$[0].default_level").value("high"))
                .andExpect(jsonPath("$[0].default_level_override").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$[0].field_sources.thinking_levels").value("upstream"))
                .andExpect(jsonPath("$[0].field_sources.default_level").value("upstream"))
                .andExpect(jsonPath("$[0].thinking_levels_hint").value(org.hamcrest.Matchers.nullValue()));
        mvc.perform(get("/api/v1/models").header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].thinking_levels[1]").value("high"))
                .andExpect(jsonPath("$[0].default_level").value("high"))
                .andExpect(jsonPath("$[0].field_sources").doesNotExist())
                .andExpect(jsonPath("$[0].operator_overrides").doesNotExist());

        // 渠道层只受理支持档位覆盖；默认档只在模型配置设置（渠道 PATCH 不再受理 default_level）
        mvc.perform(patch("/api/v1/admin/channels/ds-doc/models").param("model_id", DEEPSEEK_MODEL)
                .header("Authorization", token).contentType("application/json")
                .content("{\"thinking_levels\":[\"high\",\"max\"]}")).andExpect(status().isOk());
        mvc.perform(patch("/api/v1/admin/channels/ds-doc/models").param("model_id", DEEPSEEK_MODEL)
                .header("Authorization", token).contentType("application/json")
                .content("{\"default_level\":\"max\"}")).andExpect(status().isBadRequest());
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(jsonPath("$[0].thinking_levels.length()").value(2))
                .andExpect(jsonPath("$[0].default_level").value("high"))
                .andExpect(jsonPath("$[0].field_sources.thinking_levels").value("operator"))
                .andExpect(jsonPath("$[0].field_sources.default_level").value("upstream"));
        mvc.perform(patch("/api/v1/admin/channels/ds-doc/models").param("model_id", DEEPSEEK_MODEL)
                .header("Authorization", token).contentType("application/json")
                .content("{\"thinking_levels\":null}")).andExpect(status().isOk());

        // 重新同步：差异项含支持档位、不含默认档（非独立可确认项）；确认支持档位时按候选快照推导默认档更新
        deepseekBody.set("{\"data\":[{\"id\":\"deepseek-v4.1\",\"context_window\":128000,"
                + "\"max_output_tokens\":8192,\"input_modalities\":[\"text\"],\"output_modalities\":[\"text\"],"
                + "\"effort\":{\"supported_levels\":[\"high\",\"max\"],\"default_level\":\"max\"}}]}");
        JsonNode resync = json.readTree(mvc.perform(post("/api/v1/admin/channels/ds-doc/models/resync")
                .param("model_id", DEEPSEEK_MODEL).header("Authorization", token))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        JsonNode diff = resync.path("diffs").get(0);
        assertThat(diff.path("items").toString()).contains("\"field\":\"thinking_levels\"")
                .doesNotContain("\"field\":\"default_level\"");
        mvc.perform(post("/api/v1/admin/model-sync-diffs/{id}/confirm", diff.path("id").asText())
                .header("Authorization", token).contentType("application/json")
                .content("{\"fields\":[\"default_level\"]}")).andExpect(status().isBadRequest());
        mvc.perform(post("/api/v1/admin/model-sync-diffs/{id}/confirm", diff.path("id").asText())
                .header("Authorization", token).contentType("application/json")
                .content("{\"fields\":[\"thinking_levels\"]}")).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT thinking_levels FROM business_model_sync_snapshot WHERE model_id=?",
                String.class, DEEPSEEK_MODEL)).isEqualTo("[\"high\", \"max\"]");
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_sync_snapshot WHERE model_id=?",
                String.class, DEEPSEEK_MODEL)).isEqualTo("max");
        assertThat(jdbc.queryForObject("SELECT operator_overrides FROM business_model_sync_snapshot"
                + " WHERE model_id=?", String.class, DEEPSEEK_MODEL)).doesNotContain("default_level");

        // 覆盖层默认档（唯一运营入口）：必须属支持档位 [high,max]；xhigh 在扩展支持档位后合法；null 清除
        mvc.perform(put("/api/v1/admin/models/defaults").param("model_id", DEEPSEEK_MODEL)
                .header("Authorization", token).contentType("application/json")
                .content("{\"is_available\":true,\"default_level\":\"xhigh\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"))
                .andExpect(jsonPath("$.trace_id").isString());
        mvc.perform(patch("/api/v1/admin/channels/ds-doc/models").param("model_id", DEEPSEEK_MODEL)
                .header("Authorization", token).contentType("application/json")
                .content("{\"thinking_levels\":[\"high\",\"xhigh\",\"max\"]}")).andExpect(status().isOk());
        mvc.perform(put("/api/v1/admin/models/defaults").param("model_id", DEEPSEEK_MODEL)
                .header("Authorization", token).contentType("application/json")
                .content("{\"is_available\":true,\"default_level\":\"xhigh\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.default_level").value("xhigh"))
                .andExpect(jsonPath("$.default_level_override").value("xhigh"));
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id=?",
                String.class, DEEPSEEK_MODEL)).isEqualTo("xhigh");
        mvc.perform(put("/api/v1/admin/models/defaults").param("model_id", DEEPSEEK_MODEL)
                .header("Authorization", token).contentType("application/json")
                .content("{\"is_available\":true,\"default_level\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.default_level").value("max"))
                .andExpect(jsonPath("$.default_level_override").value(org.hamcrest.Matchers.nullValue()));
    }

    @Test
    void docPresetAndFamilyInferenceHintOnlyForNativeEndpoint() throws Exception {
        // 原生端点（已登记 native_models_url）：按模型族套用官方文档预置并给出推断提示
        mvc.perform(post("/api/v1/admin/channels/ds-native/models").header("Authorization", token)
                .contentType("application/json")
                .content("{\"models\":[{\"upstream_model_id\":\"deepseek-v4.1-flash-1017\"}]}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.added").value(1));
        String nativeModel = "dashscope/deepseek-v4.1-flash-1017";
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].thinking_levels[0]")
                        .value("low"))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].thinking_levels[1]")
                        .value("high"))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].thinking_levels[2]")
                        .value("max"))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].default_level").value("high"))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].field_sources.thinking_levels")
                        .value("preset"))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].thinking_levels_hint")
                        .value(org.hamcrest.Matchers.contains(org.hamcrest.Matchers.containsString("未取证"))));
        mvc.perform(get("/api/v1/models").header("Authorization", token))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].thinking_levels[1]").value("high"))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].thinking_levels_hint").doesNotExist());
        // 运营覆盖支持档位为 [low,max]：默认档仍由快照预置 high 推导 → 不在支持档位内按回落规则得 max
        mvc.perform(patch("/api/v1/admin/channels/ds-native/models").param("model_id", nativeModel)
                .header("Authorization", token).contentType("application/json")
                .content("{\"thinking_levels\":[\"low\",\"max\"]}")).andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].thinking_levels[0]").value("low"))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].field_sources.thinking_levels")
                        .value("operator"))
                .andExpect(jsonPath("$[?(@.model_id=='dashscope/deepseek-v4.1-flash-1017')].default_level").value("max"));

        // 自定义地址兼容端点：只取 ID，档位与默认档保持未知 null，不套用文档预置、无推断提示
        mvc.perform(post("/api/v1/admin/channels/ds-compat/models").header("Authorization", token)
                .contentType("application/json")
                .content("{\"models\":[{\"upstream_model_id\":\"kimi-k3.1-pro\"}]}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.added").value(1));
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(jsonPath("$[?(@.model_id=='moonshot/kimi-k3.1-pro')].thinking_levels")
                        .value(org.hamcrest.Matchers.contains(org.hamcrest.Matchers.nullValue())))
                .andExpect(jsonPath("$[?(@.model_id=='moonshot/kimi-k3.1-pro')].field_sources.thinking_levels")
                        .value("unknown"))
                .andExpect(jsonPath("$[?(@.model_id=='moonshot/kimi-k3.1-pro')].default_level")
                        .value(org.hamcrest.Matchers.contains(org.hamcrest.Matchers.nullValue())))
                .andExpect(jsonPath("$[?(@.model_id=='moonshot/kimi-k3.1-pro')].thinking_levels_hint")
                        .value(org.hamcrest.Matchers.contains(org.hamcrest.Matchers.nullValue())));
    }

    @Test
    void upstreamDefaultLevelOnlyChangeStillProducesDiffAndUpdatesEffectiveDefault() throws Exception {
        mvc.perform(post("/api/v1/admin/channels/ds-doc/models").header("Authorization", token)
                .contentType("application/json").content("{\"models\":[{\"upstream_model_id\":\"deepseek-v4.1\"}]}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.added").value(1));
        // 仅默认档变化（支持档位不变）：并入 thinking_levels 差异项
        deepseekBody.set("{\"data\":[{\"id\":\"deepseek-v4.1\",\"context_window\":128000,"
                + "\"max_output_tokens\":8192,\"input_modalities\":[\"text\"],\"output_modalities\":[\"text\"],"
                + "\"effort\":{\"supported_levels\":[\"low\",\"high\",\"max\"],\"default_level\":\"max\"}}]}");
        JsonNode resync = json.readTree(mvc.perform(post("/api/v1/admin/channels/ds-doc/models/resync")
                .param("model_id", DEEPSEEK_MODEL).header("Authorization", token))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertThat(resync.path("diffs").size()).isEqualTo(1);
        JsonNode item = null;
        for (JsonNode candidateItem : resync.path("diffs").get(0).path("items")) {
            if ("thinking_levels".equals(candidateItem.path("field").asText())) item = candidateItem;
        }
        assertThat(item).as("默认档变化须生成 thinking_levels 差异项").isNotNull();
        assertThat(item.path("before").path("levels").toString()).isEqualTo("[\"low\",\"high\",\"max\"]");
        assertThat(item.path("before").path("default").asText()).isEqualTo("high");
        assertThat(item.path("after").path("default").asText()).isEqualTo("max");
        mvc.perform(post("/api/v1/admin/model-sync-diffs/{id}/confirm", resync.path("diffs").get(0).path("id").asText())
                .header("Authorization", token).contentType("application/json")
                .content("{\"fields\":[\"thinking_levels\"]}")).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_sync_snapshot WHERE model_id=?",
                String.class, DEEPSEEK_MODEL)).isEqualTo("max");
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(jsonPath("$[0].default_level").value("max"))
                .andExpect(jsonPath("$[0].default_level_override").value(org.hamcrest.Matchers.nullValue()));
        // 覆盖层已设置的业务默认档不受上游默认档变化影响
        mvc.perform(put("/api/v1/admin/models/defaults").param("model_id", DEEPSEEK_MODEL)
                .header("Authorization", token).contentType("application/json")
                .content("{\"is_available\":true,\"default_level\":\"high\"}")).andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(jsonPath("$[0].default_level").value("high"))
                .andExpect(jsonPath("$[0].default_level_override").value("high"));
    }

    @Test
    void legacyDefaultLevelOverrideKeyIsHiddenAndCleanedOnPatch() throws Exception {
        mvc.perform(post("/api/v1/admin/channels/ds-doc/models").header("Authorization", token)
                .contentType("application/json").content("{\"models\":[{\"upstream_model_id\":\"deepseek-v4.1\"}]}"))
                .andExpect(status().isOk());
        jdbc.update("UPDATE business_model_sync_snapshot SET operator_overrides = JSON_OBJECT('default_level','max')"
                + " WHERE model_id=?", DEEPSEEK_MODEL);
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].operator_overrides.default_level").doesNotExist())
                .andExpect(jsonPath("$[0].default_level").value("high"));
        mvc.perform(patch("/api/v1/admin/channels/ds-doc/models").param("model_id", DEEPSEEK_MODEL)
                .header("Authorization", token).contentType("application/json")
                .content("{\"thinking_levels\":[\"high\",\"max\"]}")).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT operator_overrides FROM business_model_sync_snapshot WHERE model_id=?",
                String.class, DEEPSEEK_MODEL)).doesNotContain("default_level");
    }

    @Test
    void migrationMakesOverlayDefaultLevelNullableAndAddsSnapshotColumns() {
        assertThat(jdbc.queryForObject("SELECT IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()"
                + " AND TABLE_NAME='business_model_overlay' AND COLUMN_NAME='default_level'", String.class)).isEqualTo("YES");
        assertThat(jdbc.queryForObject("SELECT COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()"
                + " AND TABLE_NAME='business_model_overlay' AND COLUMN_NAME='default_level'", String.class)).isNull();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()"
                + " AND TABLE_NAME='business_model_sync_snapshot' AND COLUMN_NAME IN ('thinking_levels','default_level')",
                Integer.class)).isEqualTo(2);
        jdbc.update("INSERT INTO business_model_overlay (model_id,is_available) VALUES ('m-null',1)");
        assertThat(jdbc.queryForObject("SELECT default_level FROM business_model_overlay WHERE model_id='m-null'",
                String.class)).isNull();
    }
}
