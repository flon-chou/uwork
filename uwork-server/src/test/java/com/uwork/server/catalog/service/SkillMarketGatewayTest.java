package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

/**
 * SkillHub 与魔搭技能网关单测（T4；本地 HttpServer 模拟上游，不调用真实外部服务）：
 * SkillHub 固定每页 20 条且 page 从 1 起始；魔搭 search/page_size/page_number 参数生效且 owner 含 @ 合法；
 * 非 2xx/空列表（缺数组）/响应超限/非法 JSON 均映射脱敏错误码；标识白名单外（含路径穿越）拒绝。
 */
class SkillMarketGatewayTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private HttpServer server;
    private int port;
    private final CopyOnWriteArrayList<String> requests = new CopyOnWriteArrayList<>();
    private final AtomicReference<String> searchOwnerPattern = new AtomicReference<>("");

    private SkillHubGateway skillHub;
    private ModelScopeSkillGateway modelScope;
    private SkillMarketGateway gateway;

    @BeforeEach
    void setUp() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        port = server.getAddress().getPort();
        registerFixtures();
        server.start();
        CapabilitySourceProperties properties = new CapabilitySourceProperties(
                "http://127.0.0.1:" + port,
                "http://127.0.0.1:" + port,
                "http://127.0.0.1:" + port,
                1024 * 1024);
        SourceHttpClient http = new SourceHttpClient(properties);
        skillHub = new SkillHubGateway(properties, http, MAPPER);
        modelScope = new ModelScopeSkillGateway(properties, http, MAPPER);
        gateway = new SkillMarketGateway(skillHub, modelScope);
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    private void registerFixtures() {
        // SkillHub 搜索：固定每页 20 条（本夹具一页即 20 条）；记录查询串
        server.createContext("/v1/skills", exchange -> {
            String query = exchange.getRequestURI().getQuery();
            requests.add("/v1/skills?" + query);
            byte[] body;
            if (query != null && query.contains("keyword=超限")) {
                body = new byte[2 * 1024 * 1024]; // 2MB（超过夹具 1MB 上限）
            } else if (query != null && query.contains("keyword=坏JSON")) {
                body = "not-json".getBytes(StandardCharsets.UTF_8);
            } else if (query != null && query.contains("keyword=缺数组")) {
                body = "{\"total\":0}".getBytes(StandardCharsets.UTF_8);
            } else {
                StringBuilder items = new StringBuilder();
                for (int i = 0; i < 20; i++) {
                    if (i > 0) {
                        items.append(',');
                    }
                    items.append("{\"slug\":\"skill-").append(i).append("\",\"name\":\"技能")
                            .append(i).append("\",\"publisher\":\"uwork\",\"latest_version\":\"1.0.")
                            .append(i).append("\",\"summary\":\"s\",\"license\":\"MIT\"}");
                }
                body = ("{\"total\":20,\"items\":[" + items + "]}").getBytes(StandardCharsets.UTF_8);
            }
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(body);
            }
        });
        // SkillHub 条目详情/归档：ok 与 500 两种
        server.createContext("/v1/skills/demo", exchange -> {
            String path = exchange.getRequestURI().getPath();
            if (path.endsWith("/archive")) {
                byte[] zip = "PK-demo-archive".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, zip.length);
                try (OutputStream os = exchange.getResponseBody()) {
                    os.write(zip);
                }
                return;
            }
            byte[] body = ("{\"slug\":\"demo\",\"name\":\"演示技能\",\"publisher\":\"uwork\","
                    + "\"latest_version\":\"1.2.3\",\"summary\":\"s\",\"license\":\"Apache-2.0\","
                    + "\"skill_md\":\"# demo\"}").getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(body);
            }
        });
        server.createContext("/v1/skills/broken", exchange -> {
            exchange.sendResponseHeaders(500, -1);
        });
        // 魔搭技能搜索：断言 page_size/page_number；owner 含 @
        server.createContext("/skills", exchange -> {
            String path = exchange.getRequestURI().getPath();
            String query = exchange.getRequestURI().getQuery();
            if (path.equals("/skills")) {
                requests.add("/skills?" + query);
                byte[] body;
                if (query != null && query.contains("search=缺数组")) {
                    body = "{\"total\":0}".getBytes(StandardCharsets.UTF_8);
                } else {
                    body = ("{\"total\":1,\"data\":[{\"owner\":\"org@user\",\"name\":\"demo-mskill\","
                            + "\"display_name\":\"魔搭技能\",\"version\":\"2.0.0\","
                            + "\"description\":\"d\",\"license\":\"MIT\"}]}")
                            .getBytes(StandardCharsets.UTF_8);
                }
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, body.length);
                try (OutputStream os = exchange.getResponseBody()) {
                    os.write(body);
                }
                return;
            }
            // /skills/{owner}/{name} 详情
            if (path.endsWith("/resolve/main/skill.zip")) {
                byte[] zip = "PK-mskill-archive".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, zip.length);
                try (OutputStream os = exchange.getResponseBody()) {
                    os.write(zip);
                }
                return;
            }
            byte[] body = ("{\"owner\":\"org@user\",\"name\":\"demo-mskill\",\"display_name\":\"魔搭技能\","
                    + "\"version\":\"2.0.0\",\"description\":\"d\",\"license\":\"MIT\","
                    + "\"readme\":\"# mskill\"}").getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(body);
            }
        });
    }

    @Test
    void skillHubSearchUsesFixedPageSizeAndOneBasedPage() {
        var result = gateway.search("skillhub", "技能", 1);
        assertThat(result.items()).hasSize(20);
        assertThat(result.page()).isEqualTo(1);
        assertThat(result.total()).isEqualTo(20);
        assertThat(requests.stream().filter(r -> r.startsWith("/v1/skills?"))
                .findFirst().orElse("")).contains("page=1").contains("keyword=");
        // page 0 归一到 1
        var zeroPage = gateway.search("skillhub", "技能", 0);
        assertThat(zeroPage.page()).isEqualTo(1);
    }

    @Test
    void skillHubPreviewAndDownloadUseFixedPaths() {
        var preview = gateway.preview("skillhub", "demo");
        assertThat(preview.displayName()).isEqualTo("演示技能");
        assertThat(preview.skillMarkdown()).isEqualTo("# demo");
        var pkg = gateway.download("skillhub", "demo");
        assertThat(new String(pkg.archive(), StandardCharsets.UTF_8)).contains("PK-demo-archive");
        assertThat(pkg.source().get("type")).isEqualTo("skillhub");
        assertThat(pkg.iconKey()).isEqualTo("skillhub");
    }

    @Test
    void modelScopeSearchSendsPageSizeAndPageNumberAndAllowsAtOwner() {
        var result = gateway.search("modelscope", "技能", 3);
        assertThat(result.page()).isEqualTo(3);
        assertThat(requests.stream().filter(r -> r.startsWith("/skills?"))
                .findFirst().orElse("")).contains("page_size=20").contains("page_number=3");
        // owner 含 @ 合法
        assertThat(result.items().get(0).externalId()).isEqualTo("org@user/demo-mskill");
        assertThat(result.items().get(0).iconKey()).isEqualTo("modelscope");
    }

    @Test
    void modelScopePreviewAndDownloadWithAtOwner() {
        var preview = gateway.preview("modelscope", "org@user/demo-mskill");
        assertThat(preview.publisher()).isEqualTo("org@user");
        assertThat(preview.skillMarkdown()).isEqualTo("# mskill");
        var pkg = gateway.download("modelscope", "org@user/demo-mskill");
        assertThat(new String(pkg.archive(), StandardCharsets.UTF_8)).contains("PK-mskill-archive");
    }

    @Test
    void upstreamFailuresMapToSanitizedErrors() {
        // 非 2xx
        assertThatThrownBy(() -> gateway.preview("skillhub", "broken"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE))
                .hasMessageNotContaining("500");
        // 非法 JSON
        assertThatThrownBy(() -> gateway.search("skillhub", "坏JSON", 1))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE))
                .hasMessageNotContaining("not-json");
        // 缺数组（空结构）
        assertThatThrownBy(() -> gateway.search("skillhub", "缺数组", 1))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE));
        assertThatThrownBy(() -> gateway.search("modelscope", "缺数组", 1))
                .isInstanceOf(ApiException.class);
        // 响应超限（夹具上限 1MB，响应 2MB）
        assertThatThrownBy(() -> gateway.search("skillhub", "超限", 1))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE));
    }

    @Test
    void unsupportedSourceAndIllegalIdentifierRejected() {
        // 前端请求不得携带任意 base URL：未知 source 拒绝
        assertThatThrownBy(() -> gateway.search("http://evil.example", "x", 1))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE));
        // 标识白名单外（含路径穿越）拒绝
        assertThatThrownBy(() -> gateway.preview("skillhub", "../escape"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND));
        assertThatThrownBy(() -> gateway.preview("modelscope", "org@user/na me"))
                .isInstanceOf(ApiException.class);
    }
}
