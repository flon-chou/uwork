package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

/**
 * SkillHub 与魔搭技能网关单测（T4；本地 HttpServer 模拟上游，不调用真实外部服务）：
 * SkillHub 真实契约 /api/skills（page 从 1 起始、忽略 size 恒 20 条、code/data.skills 包裹）、
 * 下载 /api/v1/download；魔搭真实契约 /skills（page_size/page_number、success/data.skills 包裹、
 * display_name/description/owner 空值回退）、归档 /archive/zip/master；
 * 非 2xx/空列表（缺数组）/响应超限/非法 JSON 均映射脱敏错误码；标识白名单外（含路径穿越）拒绝。
 */
class SkillMarketGatewayTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private HttpServer server;
    private int port;
    private final CopyOnWriteArrayList<String> requests = new CopyOnWriteArrayList<>();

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
                "http://127.0.0.1:" + port,
                1024 * 1024, "", true);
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
        // SkillHub 真实搜索契约：/api/skills?page=&order=desc&sortBy=score&size=20[&keyword=]；
        // 响应 {code,message,data:{skills[],total}}（上游忽略 size 恒 20 条/页，本夹具 20 条）
        server.createContext("/api/skills", exchange -> {
            String query = exchange.getRequestURI().getQuery();
            requests.add("/api/skills?" + query);
            byte[] body;
            if (query != null && query.contains("keyword=超限")) {
                body = new byte[2 * 1024 * 1024]; // 2MB（超过夹具 1MB 上限）
            } else if (query != null && query.contains("keyword=坏JSON")) {
                body = "not-json".getBytes(StandardCharsets.UTF_8);
            } else if (query != null && query.contains("keyword=缺数组")) {
                body = "{\"code\":0,\"message\":\"ok\",\"data\":{}}".getBytes(StandardCharsets.UTF_8);
            } else if (query != null && query.contains("keyword=业务码")) {
                body = "{\"code\":500,\"message\":\"upstream-detail\",\"data\":{}}"
                        .getBytes(StandardCharsets.UTF_8);
            } else if (query != null && query.contains("keyword=demo")) {
                body = ("{\"code\":0,\"message\":\"ok\",\"data\":{\"skills\":["
                        + "{\"slug\":\"demo\",\"name\":\"演示技能\",\"description\":\"d\","
                        + "\"namespace\":{\"canonicalName\":\"@uwork/demo\"},"
                        + "\"iconUrl\":\"https://cdn.example/demo.png\",\"version\":\"1.2.3\","
                        + "\"ownerName\":\"uwork\",\"downloads\":42}],\"total\":1}}")
                        .getBytes(StandardCharsets.UTF_8);
            } else if (query != null && query.contains("keyword=dup")) {
                // D-2 夹具：同 slug 三个不同 canonicalName，图标各异（C 无图）
                body = ("{\"code\":0,\"message\":\"ok\",\"data\":{\"skills\":["
                        + "{\"slug\":\"dup\",\"name\":\"重复A\",\"description\":\"a\","
                        + "\"namespace\":{\"canonicalName\":\"@org-a/dup\"},"
                        + "\"iconUrl\":\"https://cdn.example/a.png\",\"version\":\"1.0.0\","
                        + "\"ownerName\":\"org-a\",\"downloads\":10},"
                        + "{\"slug\":\"dup\",\"name\":\"重复B\",\"description\":\"b\","
                        + "\"namespace\":{\"canonicalName\":\"@org-b/dup\"},"
                        + "\"iconUrl\":\"https://cdn.example/b.png\",\"version\":\"1.0.1\","
                        + "\"ownerName\":\"org-b\",\"downloads\":9},"
                        + "{\"slug\":\"dup\",\"name\":\"重复C\",\"description\":\"c\","
                        + "\"namespace\":{\"canonicalName\":\"@org-c/dup\"},"
                        + "\"iconUrl\":null,\"version\":\"1.0.2\","
                        + "\"ownerName\":\"org-c\",\"downloads\":8}],\"total\":3}}")
                        .getBytes(StandardCharsets.UTF_8);
            } else {
                StringBuilder items = new StringBuilder();
                for (int i = 0; i < 20; i++) {
                    if (i > 0) {
                        items.append(',');
                    }
                    items.append("{\"slug\":\"skill-").append(i).append("\",\"name\":\"技能")
                            .append(i).append("\",\"description\":\"s\","
                                    + "\"namespace\":{\"canonicalName\":\"@uwork/skill-")
                            .append(i).append("\"},"
                                    + "\"iconUrl\":\"https://cdn.example/i.png\",\"version\":\"1.0.")
                            .append(i).append("\",\"ownerName\":\"uwork\",\"downloads\":10}");
                }
                body = ("{\"code\":0,\"message\":\"ok\",\"data\":{\"skills\":[" + items
                        + "],\"total\":40}}").getBytes(StandardCharsets.UTF_8);
            }
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(body);
            }
        });
        // SkillHub 真实下载契约：/api/v1/download?slug={enc}&source=dsh → zip 字节
        server.createContext("/api/v1/download", exchange -> {
            String query = exchange.getRequestURI().getQuery();
            requests.add("/api/v1/download?" + query);
            if (query == null || !query.contains("source=dsh")) {
                exchange.sendResponseHeaders(400, -1);
                return;
            }
            byte[] zip;
            if (query.contains("broken")) {
                exchange.sendResponseHeaders(500, -1);
                return;
            } else if (query.contains("no-skill-md")) {
                zip = zipOf(Map.of("demo/readme.txt", "x"));
            } else {
                zip = zipOf(Map.of("demo-skill-master/SKILL.md", "# demo"));
            }
            exchange.sendResponseHeaders(200, zip.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(zip);
            }
        });
        // 魔搭技能真实搜索契约：/skills?page_size=20&page_number=N[&search=] →
        // {success,request_id,data:{skills[],total}}；条目 id=owner/name、owner 含 @、display_name 可空
        server.createContext("/skills", exchange -> {
            String rawPath = exchange.getRequestURI().getRawPath();
            String path = exchange.getRequestURI().getPath();
            String query = exchange.getRequestURI().getQuery();
            if (path.equals("/skills")) {
                requests.add("/skills?" + query);
                byte[] body;
                if (query != null && query.contains("search=缺数组")) {
                    body = "{\"success\":true,\"data\":{}}".getBytes(StandardCharsets.UTF_8);
                } else if (query != null && query.contains("search=失败")) {
                    body = "{\"success\":false,\"request_id\":\"upstream-req\",\"data\":{}}"
                            .getBytes(StandardCharsets.UTF_8);
                } else {
                    body = ("{\"success\":true,\"request_id\":\"r\",\"data\":{\"skills\":["
                            + "{\"id\":\"org@user/demo-mskill\",\"display_name\":\"魔搭技能\","
                            + "\"description\":\"d\",\"owner\":\"org@user\",\"license\":\"MIT\","
                            + "\"logo_url\":\"https://x/logo.png\",\"downloads\":5},"
                            + "{\"id\":\"@AMap-Web/amap-lbs-skill\",\"display_name\":\"\","
                            + "\"description\":\"\",\"owner\":\"\",\"logo_url\":\"https://x/y.png\","
                            + "\"locales\":{\"zh\":{\"description\":\"高德技能\"}}}"
                            + "],\"total\":2}}").getBytes(StandardCharsets.UTF_8);
                }
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, body.length);
                try (OutputStream os = exchange.getResponseBody()) {
                    os.write(body);
                }
                return;
            }
            if (path.endsWith("/archive/zip/master")) {
                requests.add("ARCHIVE:" + rawPath);
                byte[] zip = zipOf(Map.of("skills-demo-mskill-master-abc/SKILL.md", "# mskill"));
                exchange.sendResponseHeaders(200, zip.length);
                try (OutputStream os = exchange.getResponseBody()) {
                    os.write(zip);
                }
                return;
            }
            exchange.sendResponseHeaders(404, -1);
        });
    }

    private static byte[] zipOf(Map<String, String> entries) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (Map.Entry<String, String> entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        } catch (IOException e) {
            throw new IllegalStateException("测试 zip 构造失败", e);
        }
        return out.toByteArray();
    }

    @Test
    void skillHubSearchAlignsRealContract() throws Exception {
        var result = gateway.search("skillhub", "技能", 1);
        assertThat(result.items()).hasSize(20);
        assertThat(result.page()).isEqualTo(1);
        assertThat(result.total()).isEqualTo(40);
        String searchRequest = requests.stream().filter(r -> r.startsWith("/api/skills?"))
                .findFirst().orElse("");
        assertThat(searchRequest).contains("page=1").contains("order=desc")
                .contains("sortBy=score").contains("size=20").contains("keyword=");
        // 条目映射：namespace.canonicalName→external_id（D-2 唯一身份）、name→display_name、
        // ownerName→publisher、description→summary；上游 iconUrl 仅进内部字段
        var first = result.items().get(0);
        assertThat(first.external_id()).isEqualTo("@uwork/skill-0");
        assertThat(first.display_name()).isEqualTo("技能0");
        assertThat(first.publisher()).isEqualTo("uwork");
        assertThat(first.summary()).isEqualTo("s");
        assertThat(first.version()).isEqualTo("1.0.0");
        assertThat(first.icon_key()).isNull();
        assertThat(first.icon_url()).isEqualTo("https://cdn.example/i.png");
        // 远程图标地址绝不进入 API 响应（@JsonIgnore）
        assertThat(MAPPER.writeValueAsString(result))
                .doesNotContain("icon_url").doesNotContain("cdn.example");
        // downloads 目录行元信息：上游 downloads 原样映射
        assertThat(first.downloads()).isEqualTo(10);
        // page 0 归一到 1
        var zeroPage = gateway.search("skillhub", "技能", 0);
        assertThat(zeroPage.page()).isEqualTo(1);
    }

    @Test
    void skillHubPreviewAndDownloadUseCanonicalIdentity() {
        var preview = gateway.preview("skillhub", "@uwork/demo");
        assertThat(preview.display_name()).isEqualTo("演示技能");
        assertThat(preview.publisher()).isEqualTo("uwork");
        assertThat(preview.version()).isEqualTo("1.2.3");
        assertThat(preview.skill_md()).isEqualTo("# demo");
        assertThat(preview.icon_key()).isNull();
        assertThat(requests.stream().filter(r -> r.startsWith("/api/v1/download?"))
                .findFirst().orElse(""))
                .contains("slug=@uwork/demo").contains("source=dsh");

        var pkg = gateway.download("skillhub", "@uwork/demo");
        assertThat(pkg.display_name()).isEqualTo("演示技能");
        assertThat(pkg.skill_md()).isEqualTo("# demo");
        assertThat(pkg.icon_key()).isNull();
        assertThat(pkg.source().get("type")).isEqualTo("skillhub");
        assertThat(new String(pkg.archive(), StandardCharsets.UTF_8))
                .contains("demo-skill-master/SKILL.md");
    }

    @Test
    void duplicateSlugItemsKeepDistinctCanonicalIdentityAndIcon() throws Exception {
        var result = gateway.search("skillhub", "dup", 1);
        assertThat(result.items()).extracting(item -> item.external_id())
                .containsExactly("@org-a/dup", "@org-b/dup", "@org-c/dup");
        // 召回按 publicSlug 搜索并匹配 canonicalName：各条目取各自图标，无图条目为 null
        assertThat(gateway.iconUrl("skillhub", "@org-a/dup"))
                .isEqualTo("https://cdn.example/a.png");
        assertThat(gateway.iconUrl("skillhub", "@org-b/dup"))
                .isEqualTo("https://cdn.example/b.png");
        assertThat(gateway.iconUrl("skillhub", "@org-c/dup")).isNull();
        // 旧 slug 键不做双读/别名：非法身份键直接拒绝
        assertThatThrownBy(() -> gateway.iconUrl("skillhub", "dup"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND));
    }

    @Test
    void skillHubPackageWithoutSkillMdIsUnsupported() {
        assertThatThrownBy(() -> gateway.preview("skillhub", "@uwork/no-skill-md"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED));
    }

    @Test
    void modelScopeSearchAlignsRealContract() {
        var result = gateway.search("modelscope", "技能", 3);
        assertThat(result.page()).isEqualTo(3);
        assertThat(result.total()).isEqualTo(2);
        assertThat(requests.stream().filter(r -> r.startsWith("/skills?"))
                .findFirst().orElse("")).contains("page_size=20").contains("page_number=3")
                .contains("search=");
        // 条目映射：id→external_id、owner→publisher；owner 含 @ 合法
        var first = result.items().get(0);
        assertThat(first.external_id()).isEqualTo("org@user/demo-mskill");
        assertThat(first.display_name()).isEqualTo("魔搭技能");
        assertThat(first.publisher()).isEqualTo("org@user");
        assertThat(first.summary()).isEqualTo("d");
        assertThat(first.license()).isEqualTo("MIT");
        assertThat(first.version()).isNull();
        assertThat(first.icon_key()).isNull();
        assertThat(first.icon_url()).isEqualTo("https://x/logo.png");
        // downloads 映射（缺省 0：第二条上游未提供）
        assertThat(first.downloads()).isEqualTo(5);
        // display_name 空回退 id 的 name 段；description 空回退 locales.zh.description；
        // owner 空回退 id 的 owner 段
        var second = result.items().get(1);
        assertThat(second.external_id()).isEqualTo("@AMap-Web/amap-lbs-skill");
        assertThat(second.display_name()).isEqualTo("amap-lbs-skill");
        assertThat(second.publisher()).isEqualTo("@AMap-Web");
        assertThat(second.summary()).isEqualTo("高德技能");
        assertThat(second.downloads()).isZero();
    }

    @Test
    void modelScopePreviewAndDownloadUseArchiveZip() {
        var preview = gateway.preview("modelscope", "org@user/demo-mskill");
        assertThat(preview.publisher()).isEqualTo("org@user");
        assertThat(preview.display_name()).isEqualTo("魔搭技能");
        assertThat(preview.skill_md()).isEqualTo("# mskill");
        assertThat(preview.icon_key()).isNull();
        assertThat(requests.stream().filter(r -> r.startsWith("ARCHIVE:"))
                .findFirst().orElse(""))
                .contains("/skills/org%40user/demo-mskill/archive/zip/master");

        var pkg = gateway.download("modelscope", "org@user/demo-mskill");
        assertThat(pkg.external_id()).isEqualTo("org@user/demo-mskill");
        assertThat(pkg.skill_md()).isEqualTo("# mskill");
        assertThat(pkg.icon_key()).isNull();
        assertThat(pkg.source().get("type")).isEqualTo("modelscope");
    }

    @Test
    void upstreamFailuresMapToSanitizedErrors() {
        // 非 2xx（下载端点 500）
        assertThatThrownBy(() -> gateway.preview("skillhub", "@uwork/broken"))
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
        // 上游业务码非零（脱敏不回显上游 message/业务码）
        assertThatThrownBy(() -> gateway.search("skillhub", "业务码", 1))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code())
                            .isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE);
                    assertThat(e.getMessage()).doesNotContain("upstream-detail");
                });
        assertThatThrownBy(() -> gateway.search("modelscope", "缺数组", 1))
                .isInstanceOf(ApiException.class);
        // 上游 success=false（脱敏不回显 request_id）
        assertThatThrownBy(() -> gateway.search("modelscope", "失败", 1))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code())
                            .isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE);
                    assertThat(e.getMessage()).doesNotContain("upstream-req");
                });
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
        // 标识白名单外（含路径穿越）拒绝；旧 slug 键（非 canonicalName）同样拒绝（无别名）
        assertThatThrownBy(() -> gateway.preview("skillhub", "../escape"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND));
        assertThatThrownBy(() -> gateway.preview("skillhub", "demo"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND));
        assertThatThrownBy(() -> gateway.preview("modelscope", "org@user/na me"))
                .isInstanceOf(ApiException.class);
    }
}