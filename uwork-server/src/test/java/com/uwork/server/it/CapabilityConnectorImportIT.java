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
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "mcp-op@example.com");
    }

    private static HttpServer startUpstream() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/mcps", exchange -> {
                String path = exchange.getRequestURI().getPath();
                byte[] body;
                if (path.equals("/mcps")) {
                    body = ("{\"total\":2,\"data\":["
                            + "{\"publisher\":\"org/demo-mcp\",\"display_name\":\"演示MCP\",\"summary\":\"s\","
                            + "\"license\":\"MIT\",\"tool_count\":3,"
                            + "\"env_schema\":{\"required_keys\":[\"API_KEY\"]},"
                            + "\"config\":{\"command\":\"npx\",\"args\":[\"-y\",\"@org/demo-mcp\"]}},"
                            + "{\"publisher\":\"org/hosted-mcp\",\"display_name\":\"托管MCP\",\"summary\":\"s\","
                            + "\"license\":\"MIT\",\"tool_count\":2,\"env_schema\":{\"required_keys\":[]},"
                            + "\"config\":null}"
                            + "]}").getBytes(StandardCharsets.UTF_8);
                } else if (path.startsWith("/mcps/org/demo-mcp")) {
                    body = ("{\"publisher\":\"org/demo-mcp\",\"display_name\":\"演示MCP\",\"summary\":\"s\","
                            + "\"license\":\"MIT\",\"readme\":\"# demo-mcp\","
                            + "\"env_schema\":{\"required_keys\":[\"API_KEY\"]},"
                            + "\"config\":{\"command\":\"npx\",\"args\":[\"-y\",\"@org/demo-mcp\"]}}")
                            .getBytes(StandardCharsets.UTF_8);
                } else {
                    body = ("{\"publisher\":\"org/hosted-mcp\",\"display_name\":\"托管MCP\",\"summary\":\"s\","
                            + "\"license\":\"MIT\",\"readme\":\"# hosted\","
                            + "\"env_schema\":{\"required_keys\":[]},\"config\":null}")
                            .getBytes(StandardCharsets.UTF_8);
                }
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, body.length);
                try (OutputStream os = exchange.getResponseBody()) {
                    os.write(body);
                }
            });
            server.start();
            return server;
        } catch (IOException e) {
            throw new IllegalStateException("假上游启动失败", e);
        }
    }

    @Test
    void searchMarksHostedOnlyAndExisting() throws Exception {
        mvc.perform(get("/api/v1/admin/capabilities/external/connectors/modelscope/search")
                        .param("keyword", "MCP")
                        .param("page", "1")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].config_available").value(true))
                .andExpect(jsonPath("$.items[1].config_available").value(false))
                .andExpect(jsonPath("$.items[0].icon_key").value("modelscope"))
                .andExpect(jsonPath("$.items[0].env_keys[0]").value("API_KEY"));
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
        assertThat(connectorJson)
                .contains("\"env_key_refs\":[\"uwork:connector:" + capabilityId + ":API_KEY\"]");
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
    void duplicateSourceAndNameRejected() throws Exception {
        importOk("it-mcp-dup-a", "org/demo-mcp", "演示MCP");
        // 同来源重复
        mvc.perform(post("/api/v1/admin/capabilities/external/connectors/modelscope/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-mcp-dup-b")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"publisher\":\"org/demo-mcp\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].error_code").value("CAPABILITY_EXTERNAL_DUPLICATE"));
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

    @Test
    void manualMcpSupportsStdioAndHttp() throws Exception {
        // stdio 分支：command/args/env_key_refs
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
        assertThat(stdioManifest).contains("\"env_key_refs\":[\"uwork:connector:" + stdioId + ":API_KEY\"]");
        assertThat(stdioManifest).doesNotContain("headers_key_refs");

        // http 分支：url/headers_key_refs
        MvcResult http = mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-http")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"http\",\"display_name\":\"远程MCP\","
                                + "\"url\":\"https://mcp.example.com/sse\","
                                + "\"header_keys\":[\"AUTH_TOKEN\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andReturn();
        String httpId = JSON.readTree(http.getResponse().getContentAsString())
                .path("items").get(0).path("capability_id").asString();
        String httpManifest = entryFromArchive(httpId, "connector.json");
        assertThat(httpManifest).contains("\"mcp_type\":\"http\"");
        assertThat(httpManifest)
                .contains("\"headers_key_refs\":[\"uwork:connector:" + httpId + ":AUTH_TOKEN\"]");

        // transport 非法 → 400 CAPABILITY_CONNECTOR_CONFIG_INVALID
        mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-manual-bad")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"websocket\",\"display_name\":\"x\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_CONNECTOR_CONFIG_INVALID"));
    }

    // ---- helpers ----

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
