package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

/**
 * 魔搭 MCP 广场网关单测（本地 HttpServer 模拟上游，不调用真实外部服务）：
 * 搜索＝PUT {mcpBase}/dolphin/mcpServers（PageSize=30/PageNumber/Query/Criterion），响应
 * {Code==200,Message,Data:{McpServer:{McpServers[],TotalCount}}}，条目 PascalCase 映射；
 * 无详情端点→预览/权威配置按 publisher 召回精确匹配；hosted-only 拒绝；错误脱敏映射。
 */
class ModelScopeMcpGatewayTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private HttpServer server;
    private String base;
    private final CopyOnWriteArrayList<String> requests = new CopyOnWriteArrayList<>();
    private final AtomicReference<String> lastMethod = new AtomicReference<>("");

    private ModelScopeMcpGateway gateway;

    @BeforeEach
    void setUp() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        int port = server.getAddress().getPort();
        base = "http://127.0.0.1:" + port;
        server.createContext("/dolphin/mcpServers", exchange -> {
            lastMethod.set(exchange.getRequestMethod());
            String body = new String(exchange.getRequestBody().readAllBytes(),
                    StandardCharsets.UTF_8);
            requests.add(body);
            byte[] response;
            if (body.contains("\"Query\":\"boom\"")) {
                exchange.sendResponseHeaders(500, -1);
                return;
            } else if (body.contains("\"Query\":\"坏JSON\"")) {
                response = "not-json".getBytes(StandardCharsets.UTF_8);
            } else if (body.contains("\"Query\":\"码非200\"")) {
                response = "{\"Code\":500,\"Message\":\"upstream-detail\",\"Data\":{}}"
                        .getBytes(StandardCharsets.UTF_8);
            } else {
                response = ("{\"Code\":200,\"Message\":\"ok\",\"Data\":{\"McpServer\":{"
                        + "\"McpServers\":["
                        + "{\"Publisher\":\"org/demo-mcp\",\"Name\":\"demo-mcp\","
                        + "\"ChineseName\":\"演示MCP\",\"AbstractCN\":\"中文摘要\",\"Abstract\":\"en\","
                        + "\"FromSiteIcon\":\"https://cdn.example/icon.png\",\"Category\":[\"地图\"],"
                        + "\"License\":\"MIT\",\"CallVolume\":100,"
                        + "\"Tools\":[{\"name\":\"a\"},{\"name\":\"b\"}],"
                        + "\"ReadmeCN\":\"# 中文说明\",\"Readme\":\"# en\","
                        + "\"ServerConfig\":[{\"mcpServers\":{\"demo\":{\"command\":\"npx\","
                        + "\"args\":[\"-y\",\"@org/demo-mcp\"]}}}],"
                        + "\"EnvSchema\":{\"properties\":{\"API_KEY\":{\"type\":\"string\"},"
                        + "\"REGION\":{}}}},"
                        + "{\"Publisher\":\"org/hosted-mcp\",\"Name\":\"hosted-mcp\","
                        + "\"ChineseName\":\"托管MCP\",\"Abstract\":\"en summary\","
                        + "\"ServerConfig\":[],\"EnvSchema\":{}}"
                        + "],\"TotalCount\":2}}}").getBytes(StandardCharsets.UTF_8);
            }
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, response.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(response);
            }
        });
        server.start();
        CapabilitySourceProperties properties =
                new CapabilitySourceProperties(
                        base, base + "/openapi/v1", base, base, 1024 * 1024, "", true);
        gateway = new ModelScopeMcpGateway(properties, new SourceHttpClient(properties), MAPPER);
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    @Test
    void searchSendsPutDolphinBodyAndMapsPascalCase() throws Exception {
        var result = gateway.search("MCP", 2);
        assertThat(lastMethod.get()).isEqualTo("PUT");
        String body = requests.get(0);
        assertThat(body).contains("\"PageSize\":30").contains("\"PageNumber\":2")
                .contains("\"Query\":\"MCP\"").contains("\"Criterion\":[]");
        assertThat(result.page()).isEqualTo(2);
        assertThat(result.total()).isEqualTo(2);
        var first = result.items().get(0);
        assertThat(first.publisher()).isEqualTo("org/demo-mcp");
        assertThat(first.display_name()).isEqualTo("演示MCP");
        assertThat(first.summary()).isEqualTo("中文摘要");
        assertThat(first.license()).isEqualTo("MIT");
        assertThat(first.tool_count()).isEqualTo(2);
        assertThat(first.env_keys()).containsExactly("API_KEY", "REGION");
        assertThat(first.config_available()).isTrue();
        // 上游 FromSiteIcon 直链直显（2026-12-05 裁定），网关不回 icon_key
        assertThat(first.icon_key()).isNull();
        assertThat(first.icon_url()).isEqualTo("https://cdn.example/icon.png");
        assertThat(MAPPER.writeValueAsString(result))
                .contains("https://cdn.example/icon.png");
        // call_count＝上游 CallVolume；未提供缺省 0
        assertThat(first.call_count()).isEqualTo(100);
        var second = result.items().get(1);
        assertThat(second.display_name()).isEqualTo("托管MCP");
        assertThat(second.summary()).isEqualTo("en summary");
        assertThat(second.tool_count()).isZero();
        assertThat(second.env_keys()).isEmpty();
        assertThat(second.config_available()).isFalse();
        assertThat(second.call_count()).isZero();
        // page 0 归一到 1
        assertThat(gateway.search("MCP", 0).page()).isEqualTo(1);
    }

    @Test
    void previewRecallsByPublisherAndExtractsReadmeAndStdio() {
        var preview = gateway.preview("org/demo-mcp");
        assertThat(requests.get(0)).contains("\"Query\":\"org/demo-mcp\"");
        assertThat(preview.display_name()).isEqualTo("演示MCP");
        assertThat(preview.summary()).isEqualTo("中文摘要");
        assertThat(preview.readme()).isEqualTo("# 中文说明");
        assertThat(preview.command()).isEqualTo("npx");
        assertThat(preview.args()).containsExactly("-y", "@org/demo-mcp");
        assertThat(preview.env_keys()).containsExactly("API_KEY", "REGION");
        assertThat(preview.icon_key()).isNull();
        assertThat(preview.rawSource().get("external_id")).isEqualTo("mcp/org/demo-mcp");
    }

    @Test
    void authorityConfigReturnsStdioAndRejectsHostedOnly() {
        var config = gateway.authorityConfig("org/demo-mcp");
        assertThat(config.command()).isEqualTo("npx");
        assertThat(config.args()).containsExactly("-y", "@org/demo-mcp");
        assertThat(config.envKeys()).containsExactly("API_KEY", "REGION");
        assertThatThrownBy(() -> gateway.authorityConfig("org/hosted-mcp"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED));
    }

    @Test
    void directoryMetaMapsNameDisplayAndSummary() {
        var meta = gateway.directoryMeta("org/demo-mcp");
        assertThat(meta.name()).isEqualTo("demo-mcp");
        assertThat(meta.displayName()).isEqualTo("演示MCP");
        assertThat(meta.summary()).isEqualTo("中文摘要");
        var hosted = gateway.directoryMeta("org/hosted-mcp");
        assertThat(hosted.name()).isEqualTo("hosted-mcp");
        assertThat(hosted.displayName()).isEqualTo("托管MCP");
        assertThat(hosted.summary()).isEqualTo("en summary");
    }

    @Test
    void unknownPublisherRecallMissMapsToItemNotFound() {
        assertThatThrownBy(() -> gateway.preview("org/unknown"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND));
    }

    @Test
    void upstreamFailuresMapToSanitizedErrors() {
        // 非 2xx
        assertThatThrownBy(() -> gateway.search("boom", 1))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE))
                .hasMessageNotContaining("500");
        // 非法 JSON
        assertThatThrownBy(() -> gateway.search("坏JSON", 1))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE))
                .hasMessageNotContaining("not-json");
        // 上游业务码非 200（脱敏不回显上游 Message）
        assertThatThrownBy(() -> gateway.search("码非200", 1))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code())
                            .isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE);
                    assertThat(e.getMessage()).doesNotContain("upstream-detail");
                });
    }

    @Test
    void publisherWhitelistRejectsIllegalIdentifiers() {
        assertThatThrownBy(() -> gateway.preview("../escape"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND));
        assertThatThrownBy(() -> gateway.preview("org/na me"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND));
    }
}