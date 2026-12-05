package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.JsonNode;

/**
 * MCP 连接器导入 IT（§3.17 目标契约；本地假上游，不调用真实外部服务）：
 * 仅 stdio 可导入（hosted-only 禁选）；EnvSchema 键白名单；生成 key_ref 格式；包内零密钥明文；
 * 重名拒绝；逐项结果；手工 MCP 的 stdio/http 两分支。客户端安装/授权/调用不在本计划验收范围。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class CapabilityConnectorImportIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    static final HttpServer UPSTREAM = startUpstream();
    static final int UPSTREAM_PORT = UPSTREAM.getAddress().getPort();

    @DynamicPropertySource
    static void sourceProps(DynamicPropertyRegistry registry) {
        registry.add("uwork.capability.sources.modelscope.base-url",
                () -> "http://127.0.0.1:" + UPSTREAM_PORT);
        registry.add("uwork.capability.sources.modelscope.mcp-base-url",
                () -> "http://127.0.0.1:" + UPSTREAM_PORT + "/api/v1");
        // 测试环境显式 loopback 白名单（R1/M8）
        registry.add("uwork.capability.sources.allow-loopback", () -> "true");
    }

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_capability_version");
        jdbc.update("DELETE FROM business_capability");
        jdbc.update("DELETE FROM business_capability_icon");
        jdbc.update("DELETE FROM business_capability_external_icon");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "mcp-op@example.com");
    }

    /** 假上游：dolphin PUT 契约（PascalCase；搜索回两条，publisher 召回回单条）。 */
    private static HttpServer startUpstream() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/api/v1/dolphin/mcpServers", exchange -> {
                String body = new String(exchange.getRequestBody().readAllBytes(),
                        StandardCharsets.UTF_8);
                if (!"PUT".equals(exchange.getRequestMethod())) {
                    exchange.sendResponseHeaders(405, -1);
                    return;
                }
                boolean demoRecall = body.contains("\"Query\":\"org/demo-mcp\"");
                boolean hostedRecall = body.contains("\"Query\":\"org/hosted-mcp\"");
                boolean badIconRecall = body.contains("\"Query\":\"org/badicon-mcp\"");
                // FromSiteIcon：B-5 导入侧下载落本地注册表（API 响应仍只回本地 icon_key）
                String icon = "\"http://127.0.0.1:" + UPSTREAM_PORT + "/cdn/mcp.png\"";
                String demo = "{\"Publisher\":\"org/demo-mcp\",\"Name\":\"demo-mcp\","
                        + "\"ChineseName\":\"演示MCP\",\"AbstractCN\":\"s\",\"License\":\"MIT\","
                        + "\"FromSiteIcon\":" + icon + ","
                        + "\"Tools\":[{\"name\":\"a\"},{\"name\":\"b\"},{\"name\":\"c\"}],"
                        + "\"ReadmeCN\":\"# demo-mcp\","
                        + "\"ServerConfig\":[{\"mcpServers\":{\"demo\":"
                        + "{\"command\":\"npx\",\"args\":[\"-y\",\"@org/demo-mcp\"]}}}],"
                        + "\"EnvSchema\":{\"properties\":{\"API_KEY\":{\"type\":\"string\"}}}}";
                String hosted = "{\"Publisher\":\"org/hosted-mcp\",\"Name\":\"hosted-mcp\","
                        + "\"ChineseName\":\"托管MCP\",\"Abstract\":\"s\",\"License\":\"MIT\","
                        + "\"Tools\":[{\"name\":\"x\"},{\"name\":\"y\"}],"
                        + "\"Readme\":\"# hosted\",\"ServerConfig\":[],\"EnvSchema\":{}}";
                String badIcon = "{\"Publisher\":\"org/badicon-mcp\",\"Name\":\"badicon-mcp\","
                        + "\"ChineseName\":\"坏图标MCP\",\"Abstract\":\"s\",\"License\":\"MIT\","
                        + "\"FromSiteIcon\":\"http://127.0.0.1:" + UPSTREAM_PORT
                        + "/cdn/missing.png\","
                        + "\"Tools\":[{\"name\":\"t\"}],\"Readme\":\"# bad\","
                        + "\"ServerConfig\":[{\"mcpServers\":{\"bad\":"
                        + "{\"command\":\"npx\",\"args\":[]}}}],\"EnvSchema\":{}}";
                String entries = demoRecall ? demo
                        : hostedRecall ? hosted
                        : badIconRecall ? badIcon
                        : demo + "," + hosted;
                int total = demoRecall || hostedRecall || badIconRecall ? 1 : 2;
                byte[] payload = ("{\"Code\":200,\"Message\":\"ok\",\"Data\":{\"McpServer\":{"
                        + "\"McpServers\":[" + entries + "],\"TotalCount\":" + total + "}}}")
                        .getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, payload.length);
                try (OutputStream os = exchange.getResponseBody()) {
                    os.write(payload);
                }
            });
            server.createContext("/cdn/mcp.png", exchange -> {
                byte[] png = pngBytes();
                exchange.getResponseHeaders().set("Content-Type", "image/png");
                exchange.sendResponseHeaders(200, png.length);
                try (OutputStream os = exchange.getResponseBody()) {
                    os.write(png);
                }
            });
            server.createContext("/cdn/missing.png", exchange -> {
                exchange.sendResponseHeaders(404, -1);
                exchange.close();
            });
            server.start();
            return server;
        } catch (IOException e) {
            throw new IllegalStateException("假上游启动失败", e);
        }
    }

    @Test
    void searchPrewarmsBrowseCacheAndNeverRemoteUrl() throws Exception {
        String body = mvc.perform(
                        get("/api/v1/admin/capabilities/external/connectors/modelscope/search")
                                .param("keyword", "MCP")
                                .param("page", "1")
                                .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].config_available").value(true))
                .andExpect(jsonPath("$.items[1].config_available").value(false))
                // 2026-12-05 裁定：预热只写缓存不注册；未登记 icon_key=null＋has_upstream_icon
                .andExpect(jsonPath("$.items[0].icon_key")
                        .value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.items[0].has_upstream_icon").value(true))
                .andExpect(jsonPath("$.items[1].icon_key")
                        .value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.items[1].has_upstream_icon").value(false))
                .andExpect(jsonPath("$.items[0].env_keys[0]").value("API_KEY"))
                .andReturn().getResponse().getContentAsString();
        assertThat(body).doesNotContain("127.0.0.1").doesNotContain("icon_url");
        // 浏览代理命中预热缓存回字节；无图条目 404
        mvc.perform(get("/api/v1/admin/capabilities/external/icon")
                        .param("source", "modelscope")
                        .param("external_id", "mcp/org/demo-mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .header().string("Content-Type", "image/png"));
        mvc.perform(get("/api/v1/admin/capabilities/external/icon")
                        .param("source", "modelscope")
                        .param("external_id", "mcp/org/hosted-mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isNotFound());
    }

    @Test
    void hostedOnlyItemIsNotImportable() throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-hosted")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/hosted-mcp\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("failed"))
                .andExpect(jsonPath("$.items[0].error_code")
                        .value("CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED"));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='mcp/org/hosted-mcp'",
                Integer.class);
        assertThat(rows).isZero();
    }

    @Test
    void envKeysOutsideSchemaWhitelistRejected() throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-badkey")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/demo-mcp\","
                                + "\"env_keys\":[\"NOT_IN_SCHEMA\"]}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("failed"))
                .andExpect(jsonPath("$.items[0].error_code")
                        .value("CAPABILITY_CONNECTOR_CONFIG_INVALID"));
    }

    /** 最小 PNG（8×8 RGB）。 */
    private static byte[] pngBytes() throws IOException {
        java.awt.image.BufferedImage image =
                new java.awt.image.BufferedImage(8, 8, java.awt.image.BufferedImage.TYPE_INT_RGB);
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        javax.imageio.ImageIO.write(image, "png", out);
        return out.toByteArray();
    }

    @Test
    void importGeneratesKeyRefsWithoutSecrets() throws Exception {
        MvcResult result = mvc.perform(post(
                                "/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-ok")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/demo-mcp\",\"env_keys\":[\"API_KEY\"]}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andReturn();
        String capabilityId = JSON.readTree(result.getResponse().getContentAsString())
                .path("items").get(0).path("capability_id").asString();
        // connector.json 内容从落盘包读取（DB manifest 列只存规范化 capability.json）
        String connectorJson = entryFromArchive(capabilityId, "connector.json");
        assertThat(connectorJson).contains("\"mcp_type\":\"stdio\"");
        assertThat(connectorJson).contains("\"command\":\"npx\"");
        // §3.10 纠错：name→key_ref 映射（对象），不得为字符串数组
        assertThat(connectorJson).contains(
                "\"env_key_refs\":{\"API_KEY\":\"uwork:connector:" + capabilityId + ":API_KEY\"}");
        assertThat(connectorJson).contains("\"auth_type\":\"none\"");
        assertThat(connectorJson).contains(
                "\"credential_keys\":[{\"key\":\"API_KEY\",\"name\":\"API_KEY\""
                        + ",\"description\":\"\",\"isRequired\":true,\"isSecret\":true"
                        + ",\"prefix\":\"\"}]");
        // 图标（B-5）：FromSiteIcon 下载落本地注册表并写能力清单 icon_key（禁远程地址）
        String capabilityJson = entryFromArchive(capabilityId, "capability.json");
        String iconKey = JSON.readTree(capabilityJson).path("icon_key").asString();
        assertThat(iconKey).matches("icon-[a-z2-7]{12}");
        assertThat(capabilityJson).doesNotContain("127.0.0.1");
        Integer iconRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_icon WHERE icon_key = ?"
                        + " AND origin = 'sync'", Integer.class, iconKey);
        assertThat(iconRows).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT icon_key FROM business_capability WHERE capability_id = ?",
                String.class, capabilityId)).isEqualTo(iconKey);
        // 包内零密钥明文：connector.json 只含 key_ref，无 env 值字段
        assertThat(connectorJson).doesNotContain("value");
        // 审计含键名与 key_ref，不含 env 值字段
        String auditMetadata = jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event WHERE action='admin.capability.external.mcp_imported'"
                        + " ORDER BY occurred_at DESC LIMIT 1",
                String.class);
        assertThat(auditMetadata).contains("API_KEY").contains("uwork:connector:");
        assertThat(auditMetadata).doesNotContain("value");
        // 来源与许可可见：draft＋source_type/external_id
        Integer drafts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability c"
                        + " JOIN business_capability_version v ON v.capability_id = c.capability_id"
                        + " WHERE c.source_type='modelscope' AND c.source_external_id='mcp/org/demo-mcp'"
                        + " AND v.status='draft'",
                Integer.class);
        assertThat(drafts).isEqualTo(1);
    }

    @Test
    void repeatImportRefreshesAndManualNameDuplicateRejected() throws Exception {
        importOk("it-mcp-dup-a", "org/demo-mcp", "演示MCP");
        // 同来源重复（D2）：不再拒绝，刷新元数据（图标同哈希→无变化）
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-dup-b")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/demo-mcp\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[0].result").value("unchanged"))
                .andExpect(jsonPath("$.items[0].capability_id").isNotEmpty());
        // 手动注册同名重名（uq_capability_name：同 kind/publisher=mcp/display_name）
        mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-name-a")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"stdio\",\"display_name\":\"手动MCP\","
                                + "\"command\":\"npx\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"));
        mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-name-b")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"stdio\",\"display_name\":\"手动MCP\","
                                + "\"command\":\"node\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("failed"))
                .andExpect(jsonPath("$.items[0].error_code").value("CAPABILITY_EXTERNAL_DUPLICATE"));
    }

    @Test
    void partialFailureKeepsSucceededItems() throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-partial")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/demo-mcp\"},"
                                + "{\"publisher\":\"org/hosted-mcp\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[1].status").value("failed"));
        Integer okRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='mcp/org/demo-mcp'",
                Integer.class);
        assertThat(okRows).isEqualTo(1);
    }

    /** 图标下载失败不阻断导入：缺省 icon_key＋逐项 warning。 */
    @Test
    void iconDownloadFailureKeepsImportSucceededWithWarning() throws Exception {
        MvcResult result = mvc.perform(post(
                                "/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-badicon")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/badicon-mcp\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[0].warning").exists())
                .andReturn();
        String capabilityId = JSON.readTree(result.getResponse().getContentAsString())
                .path("items").get(0).path("capability_id").asString();
        String capabilityJson = entryFromArchive(capabilityId, "capability.json");
        assertThat(capabilityJson).doesNotContain("icon_key");
    }

    @Test
    void manualMcpSupportsStdioAndHttp() throws Exception {
        // stdio 分支：command/args/env_key_refs（auth_type 缺省 none）
        MvcResult stdio = mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-stdio")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"stdio\",\"display_name\":\"本地MCP\","
                                + "\"command\":\"npx\",\"args\":[\"-y\",\"pkg\"],"
                                + "\"env_keys\":[\"API_KEY\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andReturn();
        String stdioId = JSON.readTree(stdio.getResponse().getContentAsString())
                .path("items").get(0).path("capability_id").asString();
        String stdioManifest = entryFromArchive(stdioId, "connector.json");
        assertThat(stdioManifest).contains("\"mcp_type\":\"stdio\"");
        assertThat(stdioManifest).contains(
                "\"env_key_refs\":{\"API_KEY\":\"uwork:connector:" + stdioId + ":API_KEY\"}");
        assertThat(stdioManifest).doesNotContain("headers_key_refs");

        // http 分支：url/headers_key_refs（custom-header 声明）
        MvcResult http = mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-http")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"http\",\"display_name\":\"远程MCP\","
                                + "\"url\":\"https://mcp.example.com/sse\","
                                + "\"auth_type\":\"custom-header\","
                                + "\"header_keys\":[\"AUTH_TOKEN\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andReturn();
        String httpId = JSON.readTree(http.getResponse().getContentAsString())
                .path("items").get(0).path("capability_id").asString();
        String httpManifest = entryFromArchive(httpId, "connector.json");
        assertThat(httpManifest).contains("\"mcp_type\":\"http\"");
        assertThat(httpManifest).contains("\"auth_type\":\"custom-header\"");
        assertThat(httpManifest)
                .contains("\"headers_key_refs\":{\"AUTH_TOKEN\":\"uwork:connector:"
                        + httpId + ":AUTH_TOKEN\"}");

        // transport 非法 → 400 CAPABILITY_CONNECTOR_CONFIG_INVALID
        mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-bad")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"websocket\",\"display_name\":\"x\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_CONNECTOR_CONFIG_INVALID"));
    }

    @Test
    void manualMcpAuthTypeBearerAndMetadata() throws Exception {
        // bearer：单键→header 名固定 Authorization、前缀 Bearer（键元数据落 connector.json）
        MvcResult bearer = mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-bearer")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"http\",\"display_name\":\"BearerMCP\","
                                + "\"url\":\"https://mcp.example.com/mcp\","
                                + "\"auth_type\":\"bearer\","
                                + "\"credential_keys\":[{\"key\":\"API_TOKEN\","
                                + "\"description\":\"访问令牌\",\"isRequired\":true}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andReturn();
        String bearerId = JSON.readTree(bearer.getResponse().getContentAsString())
                .path("items").get(0).path("capability_id").asString();
        String bearerManifest = entryFromArchive(bearerId, "connector.json");
        assertThat(bearerManifest).contains("\"auth_type\":\"bearer\"");
        assertThat(bearerManifest).contains(
                "\"headers_key_refs\":{\"Authorization\":\"uwork:connector:" + bearerId + ":API_TOKEN\"}");
        assertThat(bearerManifest).contains("\"name\":\"Authorization\"")
                .contains("\"prefix\":\"Bearer \"").contains("\"description\":\"访问令牌\"");

        // custom-header：自定义 header 名＋元数据（isRequired=false 原样落盘）
        MvcResult custom = mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-custom")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"http\",\"display_name\":\"自定义头MCP\","
                                + "\"url\":\"https://mcp.example.com/mcp\","
                                + "\"auth_type\":\"custom-header\","
                                + "\"credential_keys\":[{\"key\":\"API_KEY\",\"name\":\"X-API-Key\","
                                + "\"description\":\"组织访问密钥\",\"isRequired\":false,\"isSecret\":true}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andReturn();
        String customId = JSON.readTree(custom.getResponse().getContentAsString())
                .path("items").get(0).path("capability_id").asString();
        String customManifest = entryFromArchive(customId, "connector.json");
        assertThat(customManifest).contains(
                "\"headers_key_refs\":{\"X-API-Key\":\"uwork:connector:" + customId + ":API_KEY\"}");
        assertThat(customManifest).contains("\"isRequired\":false");

        // oauth2 预留本期拒（400）＋非法 auth_type 拒
        mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-oauth")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"http\",\"display_name\":\"OAuthMCP\","
                                + "\"url\":\"https://mcp.example.com/mcp\",\"auth_type\":\"oauth2\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_CONNECTOR_CONFIG_INVALID"));
        // auth_type=none 却声明 header_keys：逐项失败（形状非法不落库）
        mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-none-headers")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"http\",\"display_name\":\"裸头MCP\","
                                + "\"url\":\"https://mcp.example.com/mcp\","
                                + "\"header_keys\":[\"AUTH_TOKEN\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("failed"))
                .andExpect(jsonPath("$.items[0].error_code")
                        .value("CAPABILITY_CONNECTOR_CONFIG_INVALID"));
    }

    // ---- 批次分类（§3.17 2026-12-02：整批先校验再对成功项落 category_code） ----

    @Test
    void batchCategoryAppliedToSucceededItemsOnly() throws Exception {
        // 整批校验通过后：成功项落 category_code，失败项不落、也不阻断整批
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-cat-partial")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/demo-mcp\"},"
                                + "{\"publisher\":\"org/hosted-mcp\"}],"
                                + "\"categories\":[\"data-ai\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[1].status").value("failed"));
        assertThat(categoryOf("mcp/org/demo-mcp")).isEqualTo("data-ai");
    }

    @Test
    void invalidBatchCategoryRejectsWholeBatchBeforeAnyWrite() throws Exception {
        // 不存在/多选分类 → 整批拒绝（400 CAPABILITY_CATEGORY_INVALID），零写入
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-cat-ghost")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/demo-mcp\"}],"
                                + "\"categories\":[\"ghost\"]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_CATEGORY_INVALID"));
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-cat-multi")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/demo-mcp\"}],"
                                + "\"categories\":[\"data-ai\",\"other\"]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_CATEGORY_INVALID"));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='mcp/org/demo-mcp'",
                Integer.class);
        assertThat(rows).isZero();
    }

    @Test
    void manualImportLandsBatchCategoryAndRejectsInvalid() throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-cat-ok")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"stdio\",\"display_name\":\"带分类MCP\","
                                + "\"command\":\"npx\",\"categories\":[\"data-ai\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"));
        String capabilityId = jdbc.queryForObject(
                "SELECT capability_id FROM business_capability WHERE display_name='带分类MCP'"
                        + " AND kind='connector'",
                String.class);
        assertThat(jdbc.queryForObject(
                "SELECT category_code FROM business_capability WHERE capability_id = ?",
                String.class, capabilityId)).isEqualTo("data-ai");
        // appliesTo 不覆盖 connector 的分类同样整批拒绝
        mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-cat-mismatch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"stdio\",\"display_name\":\"错类MCP\","
                                + "\"command\":\"npx\",\"categories\":[\"game-spatial\"]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_CATEGORY_INVALID"));
    }

    // ---- helpers ----

    /** 按来源 external_id 读 category_code（无行或未分类返回 null）。 */
    private String categoryOf(String sourceExternalId) {
        List<String> values = jdbc.queryForList(
                "SELECT category_code FROM business_capability WHERE source_external_id = ?",
                String.class, sourceExternalId);
        return values.isEmpty() ? null : values.get(0);
    }

    /** 从落盘制品 zip 提取指定入口文件内容（target/it-artifacts/{archive_url}）。 */
    private String entryFromArchive(String capabilityId, String entryName) throws Exception {
        String archiveUrl = jdbc.queryForObject(
                "SELECT archive_url FROM business_capability_version WHERE capability_id = ?",
                String.class, capabilityId);
        java.nio.file.Path file = java.nio.file.Paths.get("target/it-artifacts").resolve(archiveUrl);
        try (java.util.zip.ZipInputStream zip = new java.util.zip.ZipInputStream(
                java.nio.file.Files.newInputStream(file))) {
            java.util.zip.ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (entry.getName().equals(entryName)) {
                    return new String(zip.readAllBytes(), StandardCharsets.UTF_8);
                }
            }
        }
        throw new IllegalStateException("包内缺入口文件：" + entryName);
    }

    /** D2：重复导入按刷新处理——图标同哈希复用原键，不新增图标行、不改能力键。 */
    @Test
    void repeatImportReusesIconWithoutNewAssetRows() throws Exception {
        importOk("it-mcp-icon-a", "org/demo-mcp", "演示MCP图标");
        Integer before = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_icon", Integer.class);
        String iconBefore = jdbc.queryForObject(
                "SELECT icon_key FROM business_capability"
                        + " WHERE source_external_id='mcp/org/demo-mcp'", String.class);
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-icon-b")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/demo-mcp\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[0].result").value("unchanged"));
        Integer after = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_icon", Integer.class);
        assertThat(after).isEqualTo(before);
        String iconAfter = jdbc.queryForObject(
                "SELECT icon_key FROM business_capability"
                        + " WHERE source_external_id='mcp/org/demo-mcp'", String.class);
        assertThat(iconAfter).isEqualTo(iconBefore);
    }

    private void importOk(String key, String publisher, String displayName) throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"" + publisher
                                + "\",\"display_name\":\"" + displayName + "\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"));
    }
}
