package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;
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
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 技能第三方同步 IT（§3.17 真实上游契约；本地假上游，不调用真实外部服务）：
 * 搜索映射（远程 iconUrl 不回传，icon_key 为 null）；同步落 draft＋来源/许可；
 * 图标下载落本地注册表并写 capability.json.icon_key 与能力级 icon_key（D4）；
 * 上游资源保留入包（D8）；图标缺失/下载失败仅 warning 不阻断；无版本回退 1.0.0；
 * 非法非空版本拒绝；幂等重放返回首次结果；同来源重复拒绝；部分失败不中断。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class CapabilitySkillSyncIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    /** 本地假上游（SkillHub 真实契约：/api/skills 搜索＋/api/v1/download 归档＋/cdn 图标）。 */
    static final HttpServer UPSTREAM = startUpstream();
    static final int UPSTREAM_PORT = UPSTREAM.getAddress().getPort();

    @DynamicPropertySource
    static void sourceProps(DynamicPropertyRegistry registry) {
        registry.add("uwork.capability.sources.skillhub.base-url",
                () -> "http://127.0.0.1:" + UPSTREAM_PORT);
        // 测试环境显式 loopback 白名单（R1/M8：生产默认拒内网/回环）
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
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "sync-op@example.com");
    }

    private static HttpServer startUpstream() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/api/skills", exchange -> {
                String query = exchange.getRequestURI().getQuery() == null
                        ? "" : exchange.getRequestURI().getQuery();
                byte[] body = ("{\"code\":0,\"message\":\"ok\",\"data\":{\"total\":5,\"skills\":["
                        + entry("demo-skill", "同步演示技能", "1.2.3", "cdn/demo.png", 42)
                        + "," + entry("noicon-skill", "无图标技能", "1.0.0", null, 1)
                        + "," + entry("badicon-skill", "坏图标技能", "1.0.0", "cdn/missing.png", 2)
                        + "," + entry("fallback-skill", "回退技能", "", null, 3)
                        + "," + entry("badver-skill", "坏版本技能", "abc", null, 4)
                        + "]}}").getBytes(StandardCharsets.UTF_8);
                if (query.contains("keyword=broken-skill")) {
                    body = "{\"code\":0,\"message\":\"ok\",\"data\":{\"total\":0,\"skills\":[]}}"
                            .getBytes(StandardCharsets.UTF_8);
                }
                respond(exchange, "application/json", body);
            });
            server.createContext("/api/v1/download", exchange -> {
                String query = exchange.getRequestURI().getQuery() == null
                        ? "" : exchange.getRequestURI().getQuery();
                if (query.contains("slug=broken-skill")) {
                    exchange.sendResponseHeaders(404, -1);
                    exchange.close();
                    return;
                }
                respond(exchange, "application/zip", skillArchive());
            });
            server.createContext("/cdn/demo.png", exchange -> respond(
                    exchange, "image/png", png()));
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

    private static String entry(String slug, String name, String version, String iconPath,
                                long downloads) {
        // SkillHub 契约：iconUrl 为上游 CDN 绝对地址（同步侧下载；不向 API 回传远程地址）
        String icon = iconPath == null ? "null"
                : "\"http://127.0.0.1:" + UPSTREAM_PORT + "/" + iconPath + "\"";
        return "{\"slug\":\"" + slug + "\",\"name\":\"" + name + "\",\"ownerName\":\"uwork\","
                + "\"version\":\"" + version + "\",\"description\":\"s\",\"iconUrl\":" + icon
                + ",\"downloads\":" + downloads + "}";
    }

    private static void respond(com.sun.net.httpserver.HttpExchange exchange, String type,
                                byte[] body) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", type);
        exchange.sendResponseHeaders(200, body.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(body);
        }
    }

    /** 最小 PNG（1×1）。 */
    private static byte[] png() throws IOException {
        java.awt.image.BufferedImage image =
                new java.awt.image.BufferedImage(8, 8, java.awt.image.BufferedImage.TYPE_INT_RGB);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(image, "png", out);
        return out.toByteArray();
    }

    /** 上游技能 zip：单层包装目录＋SKILL.md＋白名单资源＋白名单外文件（应被剔除）。 */
    private static byte[] skillArchive() throws IOException {
        Map<String, String> files = new LinkedHashMap<>();
        files.put("demo-skill/SKILL.md", "# demo");
        files.put("demo-skill/references/a.md", "ref");
        files.put("demo-skill/scripts/run.py", "print(1)");
        files.put("demo-skill/evil.exe", "MZ");
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (var entry : files.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        }
        return out.toByteArray();
    }

    @Test
    void searchMapsItemsWithoutRemoteIconEcho() throws Exception {
        mvc.perform(get("/api/v1/admin/capabilities/external/skills/search")
                        .param("source", "skillhub")
                        .param("keyword", "技能")
                        .param("page", "1")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].external_id").value("demo-skill"))
                // 远程 iconUrl 不回传（icon_key 由同步下载后落本地注册表）
                .andExpect(jsonPath("$.items[0].icon_key").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.items[0].downloads").value(42))
                .andExpect(jsonPath("$.items[0].exists").value(false));
    }

    @Test
    void syncDownloadsIconAndKeepsResources() throws Exception {
        Map<String, Object> row = syncRow("it-sync-icon", "demo-skill");
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(row.get("version")).isEqualTo("1.2.3");
        String capabilityId = String.valueOf(row.get("capability_id"));
        // 能力级 icon_key＋注册行（origin=sync）
        String iconKey = jdbc.queryForObject(
                "SELECT icon_key FROM business_capability WHERE capability_id = ?",
                String.class, capabilityId);
        assertThat(iconKey).as("sync warning=" + row.get("warning"))
                .matches("icon-[a-z2-7]{12}");
        Integer iconRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_icon WHERE icon_key = ?"
                        + " AND origin = 'sync' AND content_type = 'image/png'",
                Integer.class, iconKey);
        assertThat(iconRows).isEqualTo(1);
        // 制品 capability.json 写同一 icon_key；资源保留（D8）且白名单外文件剔除
        Map<String, byte[]> entries = archiveEntries(capabilityId);
        assertThat(new String(entries.get("capability.json"), StandardCharsets.UTF_8))
                .contains("\"icon_key\":\"" + iconKey + "\"");
        assertThat(entries).containsKeys("SKILL.md", "references/a.md", "scripts/run.py");
        assertThat(entries).doesNotContainKey("evil.exe");
    }

    @Test
    void syncCreatesEditableDraftWorkspaceWithResources() throws Exception {
        Map<String, Object> row = syncRow("it-sync-draft", "demo-skill");
        assertThat(row.get("status")).isEqualTo("succeeded");
        String capabilityId = String.valueOf(row.get("capability_id"));
        // M4：同步即建草稿工作区（编辑器首屏可见 SKILL.md＋资源）
        mvc.perform(get("/api/v1/admin/capabilities/" + capabilityId + "/draft/files")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.has_draft").value(true))
                .andExpect(jsonPath("$.files[?(@.path == 'SKILL.md')]").exists())
                .andExpect(jsonPath("$.files[?(@.path == 'references/a.md')]").exists())
                .andExpect(jsonPath("$.files[?(@.path == 'scripts/run.py')]").exists());
        // 编辑器可编辑：草稿文件内容可读（GET draft/files/content）
        mvc.perform(get("/api/v1/admin/capabilities/" + capabilityId + "/draft/files/content")
                        .param("path", "SKILL.md")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content").value("# demo"));
    }

    @Test
    void missingIconSyncSucceedsWithWarning() throws Exception {
        Map<String, Object> row = syncRow("it-sync-noicon", "noicon-skill");
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(String.valueOf(row.get("warning"))).contains("上游无图标字段");
        assertThat(jdbc.queryForObject(
                "SELECT icon_key FROM business_capability WHERE source_external_id = ?",
                String.class, "noicon-skill")).isNull();
    }

    @Test
    void iconDownloadFailureOnlyWarns() throws Exception {
        Map<String, Object> row = syncRow("it-sync-badicon", "badicon-skill");
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(String.valueOf(row.get("warning"))).contains("图标下载失败");
    }

    @Test
    void duplicateSourceItemRejectedOnSecondSync() throws Exception {
        syncOk("it-sync-dup-a", "demo-skill");
        mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-dup-b")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", "demo-skill")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("failed"))
                .andExpect(jsonPath("$.items[0].error_code").value("CAPABILITY_EXTERNAL_DUPLICATE"));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='demo-skill'",
                Integer.class);
        assertThat(rows).isEqualTo(1);
    }

    @Test
    void sameIdempotencyKeyReplaysFirstResult() throws Exception {
        String first = syncOk("it-sync-replay", "demo-skill");
        String replay = mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-replay")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", "demo-skill")))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(JSON.readTree(replay)).isEqualTo(JSON.readTree(first));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='demo-skill'",
                Integer.class);
        assertThat(rows).isEqualTo(1);
    }

    @Test
    void partialFailureDoesNotAbortBatch() throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-partial")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJsonMulti("skillhub", "fallback-skill", "broken-skill")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[1].status").value("failed"))
                .andExpect(jsonPath("$.items[1].error_code")
                        .value("CAPABILITY_EXTERNAL_ITEM_NOT_FOUND"));
        Integer okRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='fallback-skill'",
                Integer.class);
        assertThat(okRows).isEqualTo(1);
    }

    @Test
    void missingUpstreamVersionFallsBackTo1_0_0() throws Exception {
        Map<String, Object> row = syncRow("it-sync-fallback", "fallback-skill");
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(row.get("version")).isEqualTo("1.0.0");
        assertThat(String.valueOf(row.get("warning"))).contains("回退 1.0.0");
    }

    @Test
    void illegalNonBlankUpstreamVersionRejected() throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-badver")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", "badver-skill")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("failed"))
                .andExpect(jsonPath("$.items[0].error_code")
                        .value("CAPABILITY_EXTERNAL_IMPORT_FAILED"));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='badver-skill'",
                Integer.class);
        assertThat(rows).isZero();
    }

    // ---- helpers ----

    private static String asJson(String source, String externalId) {
        return "{\"source\":\"" + source + "\",\"items\":[{\"external_id\":\"" + externalId + "\"}]}";
    }

    private static String asJsonMulti(String source, String... externalIds) {
        StringBuilder items = new StringBuilder();
        for (int i = 0; i < externalIds.length; i++) {
            if (i > 0) {
                items.append(',');
            }
            items.append("{\"external_id\":\"").append(externalIds[i]).append("\"}");
        }
        return "{\"source\":\"" + source + "\",\"items\":[" + items + "]}";
    }

    private String syncOk(String idempotencyKey, String externalId) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", idempotencyKey)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", externalId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andReturn();
        return result.getResponse().getContentAsString();
    }

    private Map<String, Object> syncRow(String idempotencyKey, String externalId) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", idempotencyKey)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", externalId)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode item = JSON.readTree(result.getResponse().getContentAsString())
                .path("items").get(0);
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("status", item.path("status").asString());
        row.put("version", item.path("version").asString());
        row.put("capability_id", item.path("capability_id").asString());
        row.put("warning", item.path("warning").asString());
        return row;
    }

    /** 从落盘制品读取条目字节（target/it-artifacts）。 */
    private Map<String, byte[]> archiveEntries(String capabilityId) throws Exception {
        String archiveUrl = jdbc.queryForObject(
                "SELECT archive_url FROM business_capability_version WHERE capability_id = ?",
                String.class, capabilityId);
        Path file = Path.of("target/it-artifacts").resolve(archiveUrl);
        Map<String, byte[]> entries = new LinkedHashMap<>();
        try (ZipInputStream zip = new ZipInputStream(Files.newInputStream(file))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                entries.put(entry.getName(), zip.readAllBytes());
            }
        }
        return entries;
    }
}