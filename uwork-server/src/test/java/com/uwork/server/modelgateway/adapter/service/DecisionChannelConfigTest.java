package com.uwork.server.modelgateway.adapter.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.modelgateway.adapter.model.ChannelAdapterDefinition;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.relay.manager.SafeUpstreamHttp;
import com.uwork.server.modelgateway.relay.manager.UpstreamClient;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;
import okhttp3.Request;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class DecisionChannelConfigTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    void dashscopePresetRegistersDecisionUrlTemplateAndResolvesWorkspace() {
        ChannelAdapterService adapters = new ChannelAdapterService(JSON);
        ChannelAdapterDefinition dashscope = adapters.find("dashscope").orElseThrow();
        assertThat(dashscope.decisionUrl())
                .isEqualTo("https://{WorkspaceId}.{region}.maas.aliyuncs.com/compatible-mode/v1/systemone");

        String previousWorkspace = System.getProperty("uwork.dashscope.workspace-id");
        String previousRegion = System.getProperty("uwork.dashscope.region");
        try {
            System.clearProperty("uwork.dashscope.workspace-id");
            System.clearProperty("uwork.dashscope.region");
            assertThat(adapters.resolve("dashscope", null, null).decisionUrl()).isNull();

            System.setProperty("uwork.dashscope.workspace-id", "ws-test");
            System.setProperty("uwork.dashscope.region", "cn-beijing");
            assertThat(adapters.resolve("dashscope", null, null).decisionUrl())
                    .isEqualTo("https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone");
        } finally {
            restore("uwork.dashscope.workspace-id", previousWorkspace);
            restore("uwork.dashscope.region", previousRegion);
        }
    }

    @Test
    void customChannelDoesNotCarryDecisionUrl() {
        ChannelAdapterService adapters = new ChannelAdapterService(JSON);
        ChannelRuntimeConfig config = adapters.resolveCustom("https://upstream.invalid/v1", "openai");
        assertThat(config.rerankUrl()).isEqualTo("https://upstream.invalid/v1/reranks");
        assertThat(config.decisionUrl()).isNull();
    }

    @Test
    void decisionRequestPostsToFullConfiguredUrlWithoutAppendingChatPath() {
        Request request = ChannelUpstreamRequest.decisionRequest(
                "https://example.invalid/custom/systemone", "sk-d",
                "{\"model\":\"m\"}".getBytes(StandardCharsets.UTF_8));
        assertThat(request.method()).isEqualTo("POST");
        assertThat(request.url().toString()).isEqualTo("https://example.invalid/custom/systemone");
        assertThat(request.header("Authorization")).isEqualTo("Bearer sk-d");
        assertThat(request.header("Content-Type")).contains("application/json");
    }

    @Test
    void invalidDecisionUrlRejectedByExistingValidation() {
        for (String invalid : new String[] {
                "ftp://example.invalid/systemone",
                "https://user:pass@example.invalid/systemone",
                "https://example.invalid/systemone?x=1",
                "http://169.254.169.254/latest"}) {
            assertThatThrownBy(() -> ChannelUpstreamRequest.decisionRequest(
                    invalid, "sk-d", new byte[0]))
                    .as(invalid)
                    .isInstanceOf(ApiException.class)
                    .satisfies(error -> assertThat(((ApiException) error).code())
                            .isEqualTo(ApiError.GATEWAY_PARAM_REJECTED));
        }
        assertThatThrownBy(() -> ChannelUpstreamRequest.decisionRequest(null, "sk-d", new byte[0]))
                .isInstanceOf(ApiException.class)
                .satisfies(error -> assertThat(((ApiException) error).code())
                        .isEqualTo(ApiError.GATEWAY_CHANNEL_UNAVAILABLE));
    }

    @Test
    void upstreamClientSendsDecisionToFullUrl() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        AtomicReference<String> path = new AtomicReference<>();
        AtomicReference<String> authorization = new AtomicReference<>();
        AtomicReference<String> body = new AtomicReference<>();
        CompletableFuture<Void> handled = new CompletableFuture<>();
        server.createContext("/custom/systemone", exchange -> {
            path.set(exchange.getRequestURI().getPath());
            authorization.set(exchange.getRequestHeaders().getFirst("Authorization"));
            body.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] response = "{\"answers\":{\"q1\":{\"probability\":0.9}}}"
                    .getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, response.length);
            exchange.getResponseBody().write(response);
            exchange.close();
            handled.complete(null);
        });
        server.start();
        try {
            UpstreamClient client = new UpstreamClient(new SafeUpstreamHttp(), 0);
            int port = server.getAddress().getPort();
            UpstreamClient.UpstreamResponse response = client.sendDecision(
                    "http://127.0.0.1:" + port + "/custom/systemone",
                    "sk-decision",
                    "{\"model\":\"decision-model\",\"state\":\"s\"}".getBytes(StandardCharsets.UTF_8),
                    Duration.ofSeconds(3));
            assertThat(response.statusCode()).isEqualTo(200);
            assertThat(new String(response.body().readAllBytes(), StandardCharsets.UTF_8))
                    .contains("answers");
            handled.get();
            assertThat(path.get()).isEqualTo("/custom/systemone");
            assertThat(authorization.get()).isEqualTo("Bearer sk-decision");
            assertThat(body.get()).contains("decision-model");
        } finally {
            server.stop(0);
        }
    }

    private static void restore(String key, String value) {
        if (value == null) {
            System.clearProperty(key);
        } else {
            System.setProperty(key, value);
        }
    }
}
