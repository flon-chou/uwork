package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.ObjectMapper;

/**
 * 技能草稿编辑 IT（§3.17 draft/files；§4.5 D7；B-3）：
 * multipart 单文件上传字节无损（响应 sha256＝输入摘要＝工作区落盘＝发布制品条目字节一致）、
 * 白名单与路径越界拒绝、SKILL.md 走文本面拒、删除文件后文件树即时反映。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class CapabilitySkillDraftIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_capability_version");
        jdbc.update("DELETE FROM business_capability");
        jdbc.update("DELETE FROM business_capability_draft");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "draft-op@example.com");
    }

    @Test
    void multipartUploadIsByteLosslessThroughPublish() throws Exception {
        String capabilityId = createBlankDraft("二进制资源技能");
        // 任意二进制（含 0x00/0xFF）：PNG 头 + 非文本尾，UTF-8 往返必然丢字节，能证明字节无损
        byte[] payload = new byte[512];
        payload[0] = (byte) 0x89;
        payload[1] = 'P';
        payload[2] = 'N';
        payload[3] = 'G';
        for (int i = 4; i < payload.length; i++) {
            payload[i] = (byte) (i % 251 == 0 ? 0xFF : i % 7);
        }
        String sha = sha256Hex(payload);

        mvc.perform(multipart("/api/v1/admin/capabilities/" + capabilityId + "/draft/files/upload")
                        .file(new MockMultipartFile("file", "logo.png", "image/png", payload))
                        .param("path", "assets/logo.png")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.path").value("assets/logo.png"))
                .andExpect(jsonPath("$.size").value(payload.length))
                .andExpect(jsonPath("$.sha256").value(sha));

        // 工作区落盘字节一致（草稿文件本体在 ArtifactStorage drafts/{id}/）
        Path workspaceFile = Paths.get("target/it-artifacts").resolve("drafts")
                .resolve(capabilityId).resolve("assets/logo.png");
        assertThat(Files.readAllBytes(workspaceFile)).isEqualTo(payload);

        // 文件树即时反映
        mvc.perform(get("/api/v1/admin/capabilities/" + capabilityId + "/draft/files")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.files[?(@.path=='assets/logo.png')].size",
                        org.hamcrest.Matchers.hasItem(payload.length)));

        // 发布制品条目字节一致（往返摘要一致）
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId + "/draft/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":\"1.0.0\"}"))
                .andExpect(status().isOk());
        Map<String, byte[]> archive = publishedArchive(capabilityId);
        assertThat(archive).containsKey("assets/logo.png");
        assertThat(archive.get("assets/logo.png")).isEqualTo(payload);
    }

    @Test
    void whitelistAndTraversalAndSkillMdRejected() throws Exception {
        String capabilityId = createBlankDraft("非法上传技能");

        mvc.perform(multipart("/api/v1/admin/capabilities/" + capabilityId + "/draft/files/upload")
                        .file(new MockMultipartFile("file", "evil.exe", "application/octet-stream",
                                new byte[] {1, 2, 3}))
                        .param("path", "scripts/evil.exe")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_DRAFT_PATH_INVALID"));

        mvc.perform(multipart("/api/v1/admin/capabilities/" + capabilityId + "/draft/files/upload")
                        .file(new MockMultipartFile("file", "a.md", "text/markdown",
                                "# x".getBytes()))
                        .param("path", "../escape.md")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_DRAFT_PATH_INVALID"));

        // SKILL.md 走文本保存面（事实源 frontmatter 解析），二进制端点拒绝
        mvc.perform(multipart("/api/v1/admin/capabilities/" + capabilityId + "/draft/files/upload")
                        .file(new MockMultipartFile("file", "SKILL.md", "text/markdown",
                                "---\nname: x\n---\n".getBytes()))
                        .param("path", "SKILL.md")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CAPABILITY_DRAFT_STATE_INVALID"));
    }

    @Test
    void deleteFileRemovesFromTree() throws Exception {
        String capabilityId = createBlankDraft("删除文件技能");
        mvc.perform(multipart("/api/v1/admin/capabilities/" + capabilityId + "/draft/files/upload")
                        .file(new MockMultipartFile("file", "a.md", "text/markdown",
                                "hello".getBytes()))
                        .param("path", "references/a.md")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());

        mvc.perform(delete("/api/v1/admin/capabilities/" + capabilityId + "/draft/files/content")
                        .param("path", "references/a.md")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/capabilities/" + capabilityId + "/draft/files")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.files[?(@.path=='references/a.md')]").isEmpty());
    }

    // ---- helpers ----

    private String createBlankDraft(String displayName) throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/admin/capabilities/skills/draft")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"display_name\":\"" + displayName + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(created.getResponse().getContentAsString())
                .path("capability_id").asString();
    }

    private Map<String, byte[]> publishedArchive(String capabilityId) throws Exception {
        String archiveUrl = jdbc.queryForObject(
                "SELECT archive_url FROM business_capability_version WHERE capability_id = ?"
                        + " ORDER BY created_at DESC LIMIT 1",
                String.class, capabilityId);
        Path file = Paths.get("target/it-artifacts").resolve(archiveUrl);
        Map<String, byte[]> entries = new LinkedHashMap<>();
        try (ZipInputStream zip = new ZipInputStream(Files.newInputStream(file))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                entries.put(entry.getName(), zip.readAllBytes());
            }
        }
        return entries;
    }

    private static String sha256Hex(byte[] content) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content));
    }
}