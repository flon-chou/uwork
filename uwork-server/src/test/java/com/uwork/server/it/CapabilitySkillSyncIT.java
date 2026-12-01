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
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.context.DynamicPropertySource;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/**
 * 技能第三方同步 IT（§3.17 目标契约；本地假上游，不调用真实外部服务）：
 * 搜索返回 icon_key 而非远程图片；同步成功落 draft；来源/许可可见；同来源重复拒绝；
 * 同 key 重放返回首次结果；部分失败不中断；无版本回退 1.0.0；非法非空版本拒绝。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class CapabilitySkillSyncIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    /** 本地假上游（静态启动一次；SkillHub 契约）。 */
    static final HttpServer UPSTREAM = startUpstream();
    static final int UPSTREAM_PORT = UPSTREAM.getAddress().getPort();

    @DynamicPropertySource
    static void sourceProps(DynamicPropertyRegistry registry) {
        registry.add("uwork.capability.sources.skillhub.base-url",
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
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "sync-op@example.com");
    }

    private static HttpServer startUpstream() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/v1/skills", exchange -> {
                String path = exchange.getRequestURI().getPath();
                String query = exchange.getRequestURI().getQuery();
                String contentType = "application/json";
                byte[] body;
                if (path.equals("/v1/skills")) {
                    body = ("{\"total\":3,\"items\":["
                            + "{\"slug\":\"demo-skill\",\"name\":\"同步演示技能\",\"publisher\":\"uwork\",\"latest_version\":\"1.2.3\",\"summary\":\"s\",\"license\":\"Apache-2.0\"},"
                            + "{\"slug\":\"fallback-skill\",\"name\":\"回退技能\",\"publisher\":\"uwork\",\"latest_version\":\"\",\"summary\":\"s\",\"license\":\"MIT\"},"
                            + "{\"slug\":\"badver-skill\",\"name\":\"坏版本技能\",\"publisher\":\"uwork\",\"latest_version\":\"abc\",\"summary\":\"s\",\"license\":\"MIT\"}"
                            + "]}").getBytes(StandardCharsets.UTF_8);
                } else if (path.endsWith("/archive")) {
                    contentType = "application/zip";
                    body = "PK-placeholder-archive".getBytes(StandardCharsets.UTF_8);
                } else if (path.startsWith("/v1/skills/broken-skill")) {
                    exchange.sendResponseHeaders(404, -1);
                    exchange.close();
                    return;
                } else if (path.startsWith("/v1/skills/demo-skill")) {
                    body = ("{\"slug\":\"demo-skill\",\"name\":\"同步演示技能\",\"publisher\":\"uwork\","
                            + "\"latest_version\":\"1.2.3\",\"summary\":\"s\",\"license\":\"Apache-2.0\","
                            + "\"skill_md\":\"# demo\"}").getBytes(StandardCharsets.UTF_8);
                } else if (path.startsWith("/v1/skills/fallback-skill")) {
                    body = ("{\"slug\":\"fallback-skill\",\"name\":\"回退技能\",\"publisher\":\"uwork\","
                            + "\"latest_version\":\"\",\"summary\":\"s\",\"license\":\"MIT\","
                            + "\"skill_md\":\"# fallback\"}").getBytes(StandardCharsets.UTF_8);
                } else if (path.startsWith("/v1/skills/badver-skill")) {
                    body = ("{\"slug\":\"badver-skill\",\"name\":\"坏版本技能\",\"publisher\":\"uwork\","
                            + "\"latest_version\":\"abc\",\"summary\":\"s\",\"license\":\"MIT\","
                            + "\"skill_md\":\"# bad\"}").getBytes(StandardCharsets.UTF_8);
                } else {
                    body = "{\"total\":0,\"items\":[]}".getBytes(StandardCharsets.UTF_8);
                }
                exchange.getResponseHeaders().set("Content-Type", contentType);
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
    void searchReturnsIconKeyInsteadOfRemoteImage() throws Exception {
        mvc.perform(get("/api/v1/admin/capabilities/external/skills/search")
                        .param("source", "skillhub")
                        .param("keyword", "技能")
                        .param("page", "1")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].icon_key").value("skillhub"))
                .andExpect(jsonPath("$.items[0].external_id").value("demo-skill"))
                .andExpect(jsonPath("$.items[0].exists").value(false));
    }

    @Test
    void syncSkillLandsDraftWithSourceAndLicense() throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", "demo-skill")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[0].version").value("1.2.3"));
        // draft＋来源/许可可见（能力级 source_*；版本 draft）
        Integer drafts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability c"
                        + " JOIN business_capability_version v ON v.capability_id = c.capability_id"
                        + " WHERE c.source_type='skillhub' AND c.source_external_id='demo-skill'"
                        + " AND c.source_license='Apache-2.0' AND v.status='draft'",
                Integer.class);
        assertThat(drafts).isEqualTo(1);
    }

    @Test
    void duplicateSourceItemRejectedOnSecondSync() throws Exception {
        syncOk("it-sync-a", "demo-skill");
        // 同来源重复：HTTP 200 但逐项 CAPABILITY_EXTERNAL_DUPLICATE；原草稿保留
        mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-b")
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
        // 同 key 同请求重放：返回首次结果，不产生第二行
        String replay = mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-replay")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", "demo-skill")))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        // 语义相等（Jackson 重放反序列化不保键序；幂等语义＝返回首次结果）
        assertThat(JSON.readTree(replay)).isEqualTo(JSON.readTree(first));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='demo-skill'",
                Integer.class);
        assertThat(rows).isEqualTo(1);
    }

    @Test
    void partialFailureDoesNotAbortBatch() throws Exception {
        // 两项：fresh-skill? 用 fallback + broken：前者成功后者失败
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
        // 成功项已落库（部分失败不中断）
        Integer okRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE source_external_id='fallback-skill'",
                Integer.class);
        assertThat(okRows).isEqualTo(1);
    }

    @Test
    void missingUpstreamVersionFallsBackTo1_0_0() throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-sync-fallback")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", "fallback-skill")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andExpect(jsonPath("$.items[0].version").value("1.0.0"))
                .andExpect(jsonPath("$.items[0].warning").exists());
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
        return mvc.perform(post("/api/v1/admin/capabilities/external/skills/sync")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", idempotencyKey)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(asJson("skillhub", externalId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andReturn().getResponse().getContentAsString();
    }
}
