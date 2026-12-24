package com.uwork.server.modelgateway.channel.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiException;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.channel.dto.ChannelModelPatchRequest;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.relay.manager.SafeUpstreamHttp;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import okhttp3.Request;
import okhttp3.ResponseBody;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

class NativeModelSnapshotTest {
    final ObjectMapper json = new ObjectMapper();

    @Test
    void fourteenDisplayCapabilitiesReplaceOldLabels() {
        assertThat(CatalogEntry.CAPABILITY_ORDER).containsExactly("text", "thinking", "vision", "omni",
                "speech-recognition", "speech-synthesis", "realtime-voice", "image", "video",
                "3d-generation", "world-model", "audio-understanding", "embedding", "rerank");
    }

    @Test
    void patchAcceptsPositiveWindowsAndExplicitNullButRejectsInvalidValues() {
        assertThatCode(() -> json.readValue("{\"context_window\":1000000,\"max_output_tokens\":null}",
                ChannelModelPatchRequest.class)).doesNotThrowAnyException();
        for (String value : List.of("0", "-1", "1.5", "\"12\"")) {
            assertThatThrownBy(() -> json.readValue("{\"context_window\":" + value + "}",
                    ChannelModelPatchRequest.class)).isInstanceOf(RuntimeException.class);
        }
    }

    @Test
    void patchAcceptsPositiveEmbeddingDimensionsAndExplicitNullButRejectsInvalidValues() {
        assertThatCode(() -> json.readValue("{\"embedding_dimensions\":1024}",
                ChannelModelPatchRequest.class)).doesNotThrowAnyException();
        assertThatCode(() -> json.readValue("{\"embedding_dimensions\":null}",
                ChannelModelPatchRequest.class)).doesNotThrowAnyException();
        for (String value : List.of("0", "-1", "1.5", "\"12\"", "2147483648")) {
            assertThatThrownBy(() -> json.readValue("{\"embedding_dimensions\":" + value + "}",
                    ChannelModelPatchRequest.class)).isInstanceOf(RuntimeException.class);
        }
    }

    @Test
    void dashscopeTrAndMeOnlyNormalizeToEmbeddingAndNeverReadUpstreamDimensions() throws Exception {
        java.io.InputStream fixture = getClass().getResourceAsStream(
                "/fixtures/model_metadata/dashscope-real-snapshot-2026-12.json");
        assertThat(fixture).as("脱敏真实快照黄金夹具必须存在").isNotNull();
        JsonNode root;
        try (fixture) {
            root = json.readTree(fixture);
        }
        for (JsonNode model : root.path("output").path("models")) {
            var parsed = NativeModelCatalogService.parse(json, "dashscope", model);
            assertThat(parsed.path("embedding_dimensions").isNull())
                    .as(model.path("model").asText()).isTrue();
            assertThat(parsed.path("capabilities_norm").toString())
                    .as(model.path("model").asText()).doesNotContain("rerank");
        }
        var parsed = NativeModelCatalogService.parse(json, "dashscope", json.readTree("""
                {"model":"text-embedding-v4","capabilities":["TR"],"model_info":{"embedding_dimensions":1024}}
                """));
        assertThat(parsed.path("embedding_dimensions").isNull()).isTrue();
        assertThat(parsed.path("capabilities_raw").toString()).isEqualTo("[\"TR\"]");
        assertThat(parsed.path("capabilities_norm").toString()).isEqualTo("[\"embedding\"]");
        var me = NativeModelCatalogService.parse(json, "dashscope", json.readTree(
                "{\"model\":\"x\",\"capabilities\":[\"ME\"]}"));
        assertThat(me.path("capabilities_norm").toString()).isEqualTo("[\"embedding\"]");
        var compatible = NativeModelCatalogService.compatible(json, json.readTree(
                "{\"id\":\"x\",\"embedding_dimensions\":1024}"));
        assertThat(compatible.path("embedding_dimensions").isNull()).isTrue();
    }

    @Test
    void patchAcceptsDescriptorOverrideFieldsAndRejectsInvalidValues() {
        assertThatCode(() -> json.readValue("""
                {"model_purpose":"embedding","billing_profile":"embedding_input",
                 "embedding_dimension_options":[256,512,768,1024],
                 "embedding_dimension_default":1024,"embedding_dimensions":768}
                """, ChannelModelPatchRequest.class)).doesNotThrowAnyException();
        for (String payload : List.of(
                "{\"model_purpose\":\"unknown\"}",
                "{\"model_purpose\":\"bogus\"}",
                "{\"billing_profile\":\"unknown\"}",
                "{\"embedding_dimension_options\":[]}",
                "{\"embedding_dimension_options\":[0,512]}",
                "{\"embedding_dimension_options\":[512,512]}",
                "{\"embedding_dimension_default\":0}")) {
            assertThatThrownBy(() -> json.readValue(payload, ChannelModelPatchRequest.class))
                    .as(payload).isInstanceOf(RuntimeException.class);
        }
    }

    @Test
    void dashscopeUsesNativeGetAndPaginatesWithAllEighteenValues() throws Exception {
        AtomicInteger pages = new AtomicInteger();
        SafeUpstreamHttp http = mock(SafeUpstreamHttp.class);
        when(http.send(any(Request.class), any(Duration.class))).thenAnswer(call -> {
            Request request = call.getArgument(0);
            assertThat(request.method()).isEqualTo("GET");
            assertThat(request.url().toString()).startsWith("https://dashscope.aliyuncs.com/api/v1/models?");
            assertThat(request.url().queryParameter("page_size")).isEqualTo("100");
            assertThat(request.header("Authorization")).isEqualTo("Bearer sk-fixture");
            int page = pages.incrementAndGet();
            assertThat(request.url().queryParameter("page_no")).isEqualTo(Integer.toString(page));
            return response(200, page == 1 ? """
                {"output":{"total":2,"models":[{"model":"a","capabilities":["TG","Reasoning","VU",
                "Multimodal-Omni","Realtime-Omni","ASR","Realtime-ASR","TTS","Realtime-Text-to-Speech",
                "Realtime-Chatting","Realtime-Audio-Translate","IG","VG","3D-generation","World-Model",
                "AU","ME","TR","Future"],"model_info":{"context_window":1000000,"max_output_tokens":131072}}]}}
                """ : "{\"output\":{\"total\":2,\"models\":[{\"model\":\"b\",\"capabilities\":null}]}}");
        });
        JsonNode result = json.valueToTree(service("dashscope", http).syncModels("ch1"));
        assertThat(pages.get()).isEqualTo(2);
        assertThat(result.path("candidates").size()).isEqualTo(2);
        JsonNode a = result.path("candidates").get(0);
        assertThat(a.path("capabilities").size()).isEqualTo(13);
        assertThat(a.path("capabilities").toString()).doesNotContain("Future", "rerank");
        assertThat(a.path("context_window").asLong()).isEqualTo(1000000);
        assertThat(result.path("candidates").get(1).path("capabilities").isNull()).isTrue();
    }

    @Test
    void deepseekAndKimiParseMachineReadableFieldsWhileIdOnlyRemainsUnknown() throws Exception {
        JsonNode deepseek = candidate("deepseek", """
                {"data":[{"id":"d","context_window":1000000,"max_output_tokens":100000,
                "input_modalities":["text","image"],"output_modalities":["text"],
                "effort":{"supported_levels":["low","high"]}}]}
                """);
        assertThat(deepseek.path("capabilities").toString()).isEqualTo("[\"text\",\"thinking\",\"vision\"]");
        JsonNode kimi = candidate("moonshot", """
                {"data":[{"id":"k","context_length":262144,"supports_reasoning":false,
                "supports_image_in":false,"supports_video_in":false}]}
                """);
        assertThat(kimi.path("capabilities").toString()).isEqualTo("[\"text\"]");
        assertThat(kimi.path("context_window").asLong()).isEqualTo(262144);
        JsonNode id = candidate("minimax", "{\"data\":[{\"id\":\"m\",\"context_window\":123}]}");
        assertThat(id.path("capabilities").isNull()).isTrue();
        assertThat(id.path("context_window").isNull()).isTrue();
    }

    @Test
    void customAddressIsCompatibleEndpointSoOnlyIdsAreConsumedForEveryProvider() throws Exception {
        String body = """
                {"data":[{"id":"x/custom-1","model":"wrong-native-id","capabilities":["TG","Reasoning"],
                "model_info":{"context_window":1000000},"context_window":1000000,"max_output_tokens":8192,
                "input_modalities":["text","image"],"effort":{"supported_levels":["high"]},
                "context_length":262144,"supports_reasoning":true,"supports_image_in":true}]}
                """;
        for (String provider : List.of("dashscope", "deepseek", "moonshot")) {
            SafeUpstreamHttp http = mock(SafeUpstreamHttp.class);
            SafeUpstreamHttp.Handle returned = response(200, body);
            when(http.send(any(Request.class), any(Duration.class))).thenAnswer(call -> {
                Request request = call.getArgument(0);
                assertThat(request.url().toString()).isEqualTo("https://custom.example.test/v1/models");
                return returned;
            });
            JsonNode candidate = json.valueToTree(service(provider, http, "https://custom.example.test/v1")
                    .syncModels("ch1").candidates()).get(0);
            assertThat(candidate.path("upstream_model_id").asText()).as(provider).isEqualTo("x/custom-1");
            assertThat(candidate.path("capabilities").isNull()).as(provider).isTrue();
            assertThat(candidate.path("context_window").isNull()).as(provider).isTrue();
            assertThat(candidate.path("max_output_tokens").isNull()).as(provider).isTrue();
        }
    }

    @Test
    void deepseekEffortFieldsBecomeSupportedLevelsAndDefaultWithFallback() throws Exception {
        var parsed = NativeModelCatalogService.parse(json, "deepseek", json.readTree("""
                {"id":"d","effort":{"supported_levels":["low","high","max","minimal"],"default_level":"high"}}
                """));
        assertThat(parsed.path("thinking_levels").toString()).isEqualTo("[\"low\",\"high\",\"max\"]");
        assertThat(parsed.path("default_level").asText()).isEqualTo("high");

        // 上游未给默认档且支持档位无 high：取比 high 强的最近一档
        var fallback = NativeModelCatalogService.parse(json, "deepseek", json.readTree("""
                {"id":"d","effort":{"supported_levels":["low","max"]}}
                """));
        assertThat(fallback.path("default_level").asText()).isEqualTo("max");
        // 上游默认档不在交集：按未给默认档处理（仅 high/low/medium：最强 medium）
        var outside = NativeModelCatalogService.parse(json, "deepseek", json.readTree("""
                {"id":"d","effort":{"supported_levels":["low","medium"],"default_level":"xhigh"}}
                """));
        assertThat(outside.path("default_level").asText()).isEqualTo("medium");
        // 无 effort 字段：未知（null），不按供应商猜
        var unknown = NativeModelCatalogService.parse(json, "deepseek", json.readTree("{\"id\":\"d\"}"));
        assertThat(unknown.path("thinking_levels").isNull()).isTrue();
        assertThat(unknown.path("default_level").isNull()).isTrue();
    }

    @Test
    void docPresetsApplyOnNativeParseWhileCompatibleEndpointKeepsLevelsUnknown() throws Exception {
        var qwen = NativeModelCatalogService.parse(json, "dashscope", json.readTree("""
                {"model":"qwen3.8-flash","capabilities":["TG","Reasoning"]}
                """));
        assertThat(qwen.path("thinking_levels").toString()).isEqualTo("[\"low\",\"medium\",\"xhigh\"]");
        assertThat(qwen.path("default_level").asText()).isEqualTo("xhigh");
        var deepseekSnapshot = NativeModelCatalogService.parse(json, "dashscope", json.readTree("""
                {"model":"deepseek-v4.1-flash-1017","capabilities":["TG","Reasoning"]}
                """));
        assertThat(deepseekSnapshot.path("thinking_levels").toString()).isEqualTo("[\"low\",\"high\",\"max\"]");
        assertThat(deepseekSnapshot.path("default_level").asText()).isEqualTo("high");
        // 兼容端点（含自定义地址）只取 ID：即使模型 ID 属文档预置族也不套用预置，档位保持未知 null
        var compatible = NativeModelCatalogService.compatible(
                json, json.readTree("{\"id\":\"deepseek-v4.1-flash-1017\"}"));
        assertThat(compatible.path("thinking_levels").isNull()).isTrue();
        assertThat(compatible.path("default_level").isNull()).isTrue();
    }

    @Test
    void nativeErrorDoesNotFallBackToCompatibilityOrEmptyResults() throws Exception {
        SafeUpstreamHttp http = mock(SafeUpstreamHttp.class);
        SafeUpstreamHttp.Handle rejected = response(403, "{}");
        when(http.send(any(Request.class), any(Duration.class))).thenReturn(rejected);
        assertThatThrownBy(() -> service("dashscope", http).syncModels("ch1"))
                .isInstanceOf(ApiException.class).hasMessageContaining("403");
        verify(http, times(1)).send(any(Request.class), any(Duration.class));
    }

    JsonNode candidate(String provider, String body) throws Exception {
        SafeUpstreamHttp http = mock(SafeUpstreamHttp.class);
        SafeUpstreamHttp.Handle returned = response(200, body);
        when(http.send(any(Request.class), any(Duration.class))).thenReturn(returned);
        return json.valueToTree(service(provider, http).syncModels("ch1").candidates()).get(0);
    }

    ChannelModelSyncService service(String provider, SafeUpstreamHttp http) {
        return service(provider, http, null);
    }

    ChannelModelSyncService service(String provider, SafeUpstreamHttp http, String customBaseUrl) {
        ChannelAdminService admin = mock(ChannelAdminService.class);
        ChannelDO channel = new ChannelDO("ch1", "fixture", provider, customBaseUrl,
                customBaseUrl == null ? null : "openai",
                new byte[]{1}, "[]", "active", null, null, null, null, null);
        when(admin.find("ch1")).thenReturn(channel);
        when(admin.runtimeConfig(channel)).thenReturn(new ChannelRuntimeConfig(
                customBaseUrl == null ? "https://api.example.test/v1" : customBaseUrl, "openai", 1, 1000));
        when(admin.decryptKey(channel)).thenReturn("sk-fixture");
        return new ChannelModelSyncService(admin, mock(AuditPort.class), json, http, mock(ModelSyncSnapshotService.class), new com.uwork.server.modelgateway.adapter.service.ChannelAdapterService(json), mock(com.uwork.server.modelgateway.channel.dao.OverlayRepository.class), mock(com.uwork.server.commerce.pricing.dao.PriceModelRepository.class), mock(UpstreamPriceSyncService.class), 1000);
    }

    SafeUpstreamHttp.Handle response(int code, String body) {
        SafeUpstreamHttp.Handle response = mock(SafeUpstreamHttp.Handle.class);
        when(response.code()).thenReturn(code);
        when(response.body()).thenReturn(ResponseBody.create(body, okhttp3.MediaType.get("application/json")));
        return response;
    }
}
