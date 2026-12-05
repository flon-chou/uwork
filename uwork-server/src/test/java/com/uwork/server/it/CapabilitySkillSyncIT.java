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
 * 搜索映射（external_id＝namespace.canonicalName，远程 iconUrl 不回传）；同步落 draft＋来源/许可；
 * 图标下载落本地注册表并写 capability.json.icon_key 与能力级 icon_key（D4）；
 * 超限上游图先规范化（长边 ≤512px、≤512KB）再登记（D-1）；
 * 上游资源保留入包（D8）；图标缺失/下载失败仅 warning 不阻断；无版本回退 1.0.0；
 * 非法非空版本拒绝；幂等重放返回首次结果；同来源重复刷新；部分失败不中断。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class CapabilitySkillSyncIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    /** 上游 SKILL.md：frontmatter 含 name 与 description（首次入库闸 C5 合规）。 */
    private static final String SKILL_MD = "---\nname: demo-skill\ndescription: 演示技能用途\n---\n\n# demo";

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
        jdbc.update("DELETE FROM business_capability_external_icon");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "sync-op@example.com");
    }

    private static HttpServer startUpstream() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/api/skills", exchange -> {
                String query = exchange.getRequestURI().getQuery() == null
                        ? "" : exchange.getRequestURI().getQuery();
                byte[] body = ("{\"code\":0,\"message\":\"ok\",\"data\":{\"total\":6,\"skills\":["
                        + entry("demo-skill", "同步演示技能", "1.2.3", "cdn/demo.png", 42)
                        + "," + entry("noicon-skill", "无图标技能", "1.0.0", null, 1)
                        + "," + entry("badicon-skill", "坏图标技能", "1.0.0", "cdn/missing.png", 2)
                        + "," + entry("fallback-skill", "回退技能", "", null, 3)
                        + "," + entry("badver-skill", "坏版本技能", "abc", null, 4)
                        + "," + entry("oversize-skill", "超限图标技能", "1.0.0",
                                "cdn/oversize.png", 5)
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
                if (query.contains("broken-skill")) {
                    exchange.sendResponseHeaders(404, -1);
                    exchange.close();
                    return;
                }
                respond(exchange, "application/zip", skillArchive());
            });
            server.createContext("/cdn/demo.png", exchange -> respond(
                    exchange, "image/png", png()));
            server.createContext("/cdn/oversize.png", exchange -> {
                try {
                    respond(exchange, "image/png", pngNoise(1024, 1024));
                } catch (IOException e) {
                    exchange.sendResponseHeaders(500, -1);
                    exchange.close();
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

    private static String entry(String slug, String name, String version, String iconPath,
                                long downloads) {
        // SkillHub 契约：external_id 取 namespace.canonicalName（唯一）；iconUrl 为上游 CDN
        // 绝对地址（同步侧下载；不向 API 回传远程地址）
        String icon = iconPath == null ? "null"
                : "\"http://127.0.0.1:" + UPSTREAM_PORT + "/" + iconPath + "\"";
        return "{\"slug\":\"" + slug + "\",\"name\":\"" + name + "\",\"ownerName\":\"uwork\","
                + "\"namespace\":{\"canonicalName\":\"@uwork/" + slug + "\"},"
                + "\"version\":\"" + version + "\",\"description\":\"s\",\"iconUrl\":" + icon
                + ",\"downloads\":" + downloads + "}";
    }

    /** 身份键（D-2）：SkillHub external_id＝namespace.canonicalName。 */
    private static String canonical(String slug) {
        return "@uwork/" + slug;
    }

    private static void respond(com.sun.net.httpserver.HttpExchange exchange, String type,
                                byte[] body) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", type);
        exchange.sendResponseHeaders(200, body.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(body);
        }
    }

    /** 最小 PNG（8×8）。 */
    private static byte[] png() throws IOException {
        java.awt.image.BufferedImage image =
                new java.awt.image.BufferedImage(8, 8, java.awt.image.BufferedImage.TYPE_INT_RGB);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(image, "png", out);
        return out.toByteArray();
    }

    /** 超限 PNG（随机像素，1024×1024，体积 >512KB；D-1 规范化夹具）。 */
    private static byte[] pngNoise(int width, int height) throws IOException {
        java.awt.image.BufferedImage image =
                new java.awt.image.BufferedImage(width, height,
                        java.awt.image.BufferedImage.TYPE_INT_RGB);
        java.util.Random random = new java.util.Random(20261204L);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                image.setRGB(x, y, random.nextInt(0x1000000));
            }
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(image, "png", out);
        return out.toByteArray();
    }

    /** 上游技能 zip：单层包装目录＋SKILL.md（含 frontmatter description，D4 首次入库闸）＋白名单资源＋白名单外文件（应被剔除）。 */
    private static byte[] skillArchive() throws IOException {
        Map<String, String> files = new LinkedHashMap<>();
        files.put("demo-skill/SKILL.md", SKILL_MD);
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
    void searchPrewarmsBrowseCacheWithoutRegistering() throws Exception {
        String body = mvc.perform(get("/api/v1/admin/capabilities/external/skills/search")
                        .param("source", "skillhub")
                        .param("keyword", "技能")
                        .param("page", "1")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                // D-2：external_id＝namespace.canonicalName（不再用 slug）
                .andExpect(jsonPath("$.items[0].external_id").value("@uwork/demo-skill"))
                // 2026-12-05 裁定：搜索预热只写缓存不注册；未登记 icon_key=null＋has_upstream_icon
                .andExpect(jsonPath("$.items[0].icon_key")
                        .value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.items[0].has_upstream_icon").value(true))
                .andExpect(jsonPath("$.items[1].icon_key")
                        .value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.items[1].has_upstream_icon").value(false))
                .andExpect(jsonPath("$.items[5].external_id").value("@uwork/oversize-skill"))
                .andExpect(jsonPath("$.items[5].has_upstream_icon").value(true))
                .andExpect(jsonPath("$.items[0].downloads").value(42))
                .andExpect(jsonPath("$.items[0].exists").value(false))
                .andReturn().getResponse().getContentAsString();
        // 响应绝不出现远程图标地址或内部字段
        assertThat(body).doesNotContain("127.0.0.1").doesNotContain("icon_url");
        Integer registered = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_external_icon"
                        + " WHERE source_type='skillhub' AND external_id='@uwork/demo-skill'",
                Integer.class);
        assertThat(registered).isEqualTo(0);
        // 浏览代理命中预热缓存回字节；无图条目 404 由前端回退类型默认
        mvc.perform(get("/api/v1/admin/capabilities/external/icon")
                        .param("source", "skillhub")
                        .param("external_id", "@uwork/demo-skill")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .header().string("Content-Type", "image/png"));
        mvc.perform(get("/api/v1/admin/capabilities/external/icon")
                        .param("source", "skillhub")
                        .param("external_id", "@uwork/noicon-skill")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isNotFound());
        // D-1：超限上游图（1024×1024 PNG >512KB）经规范化后由代理回字节：长边 ≤512px 且 ≤512KB
        byte[] iconBytes = mvc.perform(get("/api/v1/admin/capabilities/external/icon")
                        .param("source", "skillhub")
                        .param("external_id", "@uwork/oversize-skill")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsByteArray();
        assertThat(iconBytes.length).isLessThanOrEqualTo(512 * 1024);
        var image = javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(iconBytes));
        assertThat(image).isNotNull();
        assertThat(Math.max(image.getWidth(), image.getHeight())).isLessThanOrEqualTo(512);
    }

    @Test
    void syncDownloadsIconAndKeepsResources() throws Exception {
        Map<String, Object> row = syncRow("it-sync-icon", canonical("demo-skill"));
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
        Map<String, Object> row = syncRow("it-sync-draft", canonical("demo-skill"));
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
                .andExpect(jsonPath("$.content").value(SKILL_MD));
    }

    @Test
    void missingIconSyncSucceedsWithWarning() throws Exception {
        Map<String, Object> row = syncRow("it-sync-noicon", canonical("noicon-skill"));
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(String.valueOf(row.get("warning"))).contains("上游无图标字段");
        assertThat(jdbc.queryForObject(
                "SELECT icon_key FROM business_capability WHERE source_external_id = ?",
                String.class, "@uwork/noicon-skill")).isNull();
    }

    @Test
    void iconDownloadFailureOnlyWarns() throws Exception {
        Map<String, Object> row = syncRow("it-sync-badicon", canonical("badicon-skill"));
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(String.valueOf(row.get("warning"))).contains("图标下载失败");
    }

    @Test
    void repeatSyncSameVersionRefreshesInsteadOfDuplicateError() throws Exception {
        syncOk("it-sync-dup-a", canonical("demo-skill"));
        // D2：同来源再次同步不再拒绝——上游无新版本，仅刷新元数据（图标同哈希→无变化）
        mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-dup-b")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", canonical("demo-skill"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[0].result").value("unchanged"))
                .andExpect(jsonPath("$.items[0].capability_id").isNotEmpty());
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='@uwork/demo-skill'",
                Integer.class);
        assertThat(rows).isEqualTo(1);
        Integer versions = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_version v"
                        + " JOIN business_capability c ON c.capability_id = v.capability_id"
                        + " WHERE c.source_external_id='@uwork/demo-skill'",
                Integer.class);
        assertThat(versions).isEqualTo(1);
    }

    @Test
    void newerUpstreamVersionAddsDraftVersionKeepingOperatorDisplayName() throws Exception {
        // 预置存量能力：上游旧版本 1.0.0，运营已改展示名
        jdbc.update("INSERT INTO business_capability (capability_id, kind, publisher,"
                        + " display_name, summary, status, source_type, source_external_id,"
                        + " source_license, upstream_version, last_synced_at, icon_key)"
                        + " VALUES ('skupgradefgh', 'skill', 'skillhub', '运营改名', NULL, 'draft',"
                        + " 'skillhub', '@uwork/demo-skill', 'MIT', '1.0.0', NOW(6), NULL)");
        Map<String, Object> row = syncRow("it-sync-upgrade", canonical("demo-skill"));
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(row.get("result")).isEqualTo("version_added");
        assertThat(row.get("version")).isEqualTo("1.2.3");
        // 展示字段不被刷新覆盖
        String displayName = jdbc.queryForObject(
                "SELECT display_name FROM business_capability WHERE capability_id='skupgradefgh'",
                String.class);
        assertThat(displayName).isEqualTo("运营改名");
        // 按既有版本机制新增 draft 版本（含图标）
        String versionStatus = jdbc.queryForObject(
                "SELECT status FROM business_capability_version"
                        + " WHERE capability_id='skupgradefgh' AND version='1.2.3'",
                String.class);
        assertThat(versionStatus).isEqualTo("draft");
        String iconKey = jdbc.queryForObject(
                "SELECT icon_key FROM business_capability WHERE capability_id='skupgradefgh'",
                String.class);
        assertThat(iconKey).matches("icon-[a-z2-7]{12}");
    }

    @Test
    void sameIdempotencyKeyReplaysFirstResult() throws Exception {
        String first = syncOk("it-sync-replay", canonical("demo-skill"));
        String replay = mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-replay")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", canonical("demo-skill"))))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(JSON.readTree(replay)).isEqualTo(JSON.readTree(first));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='@uwork/demo-skill'",
                Integer.class);
        assertThat(rows).isEqualTo(1);
    }

    @Test
    void partialFailureDoesNotAbortBatch() throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-partial")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJsonMulti("skillhub", canonical("fallback-skill"), canonical("broken-skill"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[1].status").value("failed"))
                .andExpect(jsonPath("$.items[1].error_code")
                        .value("CAPABILITY_EXTERNAL_ITEM_NOT_FOUND"));
        Integer okRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='@uwork/fallback-skill'",
                Integer.class);
        assertThat(okRows).isEqualTo(1);
    }

    @Test
    void missingUpstreamVersionFallsBackTo1_0_0() throws Exception {
        Map<String, Object> row = syncRow("it-sync-fallback", canonical("fallback-skill"));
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
                        .content(asJson("skillhub", canonical("badver-skill"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("failed"))
                .andExpect(jsonPath("$.items[0].error_code")
                        .value("CAPABILITY_EXTERNAL_IMPORT_FAILED"));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='@uwork/badver-skill'",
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
        row.put("result", item.path("result").asString());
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