package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import javax.imageio.ImageIO;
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
 * 图标资产端点 IT（§3.17 capability-icons、V15；A-1；US-PLT-02）：
 * 上传（png/jpg/svg＋上限）→ 注册→ icon_key；资产读取面访问控制（已发布消费面可读、
 * 仅草稿引用仅运营、未注册 404、未登录 401）；动态注册表锚定制品扫描（命中即通过、
 * 远程 URL/未注册键拒 CAPABILITY_ICON_KEY_INVALID）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class CapabilityIconIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;
    String userToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_capability_version");
        jdbc.update("DELETE FROM business_capability");
        jdbc.update("DELETE FROM business_capability_icon");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "icon-op@example.com");
        userToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "icon-user@example.com");
    }

    @Test
    void uploadStoresAssetAndRegistersKey() throws Exception {
        byte[] png = png(64, 64);
        String iconKey = uploadIcon(png);

        mvc.perform(get("/api/v1/capability-icons/" + iconKey)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(header().string("Content-Type", "image/png"))
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                // R1：读取面沙箱 CSP（直接打开图标 URL 不执行脚本、不加载外部资源）
                .andExpect(header().string(
                        "Content-Security-Policy", "default-src 'none'; sandbox"));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_icon WHERE icon_key = ?"
                        + " AND origin = 'upload' AND content_type = 'image/png'",
                Integer.class, iconKey);
        assertThat(rows).isEqualTo(1);
    }

    @Test
    void invalidUploadRejectedWithRegisteredCode() throws Exception {
        MockMultipartFile file = new MockMultipartFile(
                "file", "icon.txt", MediaType.TEXT_PLAIN_VALUE,
                "not-an-image".getBytes(StandardCharsets.UTF_8));
        mvc.perform(multipart("/api/v1/admin/capability-icons").file(file)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_ICON_UPLOAD_INVALID"));
    }

    @Test
    void readRequiresLoginAndHidesUnregisteredAndDraftOnly() throws Exception {
        String iconKey = uploadIcon(png(32, 32));
        // 未登录 401
        mvc.perform(get("/api/v1/capability-icons/" + iconKey))
                .andExpect(status().isUnauthorized());
        // 未注册键 404（运营亦不可读）
        mvc.perform(get("/api/v1/capability-icons/icon-ghost000000")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isNotFound());
        // 未被引用＝仅运营可见：普通用户 404，运营 200
        mvc.perform(get("/api/v1/capability-icons/" + iconKey)
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isNotFound());
        mvc.perform(get("/api/v1/capability-icons/" + iconKey)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
    }

    @Test
    void publishedCapabilityIconIsConsumerReadable() throws Exception {
        String iconKey = uploadIcon(png(48, 48));
        String capabilityId = createSkill("图标技能");
        // 动态注册表锚定制品扫描：命中上传键的 capability.json.icon_key 通过
        uploadVersion(capabilityId, "1.0.0", skillZip("1.0.0", iconKey))
                .andExpect(status().isOk());
        publish(capabilityId, "1.0.0").andExpect(status().isOk());
        // 已发布消费面：普通用户可读
        mvc.perform(get("/api/v1/capability-icons/" + iconKey)
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk());
    }

    @Test
    void putInfoAnchorsRegistryAndUnlocksConsumerRead() throws Exception {
        String iconKey = uploadIcon(png(48, 48));
        String capabilityId = createSkill("编辑图标技能");
        uploadVersion(capabilityId, "1.0.0", skillZip("1.0.0", null)).andExpect(status().isOk());
        publish(capabilityId, "1.0.0").andExpect(status().isOk());
        // 能力级 icon_key 经 PUT info 引用（D5；须命中注册表）
        mvc.perform(put("/api/v1/admin/capabilities/" + capabilityId + "/info")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"display_name\":\"编辑图标技能\",\"icon_key\":\""
                                + iconKey + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.icon_key").value(iconKey));
        // 已发布能力级引用 → 消费面可读
        mvc.perform(get("/api/v1/capability-icons/" + iconKey)
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk());
        // 未注册键（含远程 URL）拒 CAPABILITY_ICON_KEY_INVALID
        mvc.perform(put("/api/v1/admin/capabilities/" + capabilityId + "/info")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"display_name\":\"编辑图标技能\",\"icon_key\":\"http://evil/x.png\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_ICON_KEY_INVALID"));
    }

    @Test
    void draftReferencedIconStaysOperatorOnly() throws Exception {
        String iconKey = uploadIcon(png(48, 48));
        String capabilityId = createSkill("草稿图标技能");
        uploadVersion(capabilityId, "1.0.0", skillZip("1.0.0", iconKey))
                .andExpect(status().isOk());  // 仅草稿版本引用
        mvc.perform(get("/api/v1/capability-icons/" + iconKey)
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isNotFound());
        mvc.perform(get("/api/v1/capability-icons/" + iconKey)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
    }

    @Test
    void unregisteredRemoteOrNamedKeyRejectedOnUpload() throws Exception {
        String capabilityId = createSkill("坏图标技能");
        uploadVersion(capabilityId, "1.0.0", skillZip("1.0.0", "http://evil/x.png"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_ICON_KEY_INVALID"));
        uploadVersion(capabilityId, "1.0.0", skillZip("1.0.0", "not-registered"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_ICON_KEY_INVALID"));
    }

    // ---- helpers ----

    private byte[] png(int width, int height) throws IOException {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "png", out);
        return out.toByteArray();
    }

    private String uploadIcon(byte[] bytes) throws Exception {
        MockMultipartFile file = new MockMultipartFile("file", "icon.png", "image/png", bytes);
        MvcResult result = mvc.perform(multipart("/api/v1/admin/capability-icons").file(file)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn();
        String iconKey = JSON.readTree(result.getResponse().getContentAsString())
                .path("icon_key").asString();
        assertThat(iconKey).matches("icon-[a-z2-7]{12}");
        return iconKey;
    }

    private String createSkill(String displayName) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/capabilities")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"skill\",\"publisher\":\"uwork\","
                                + "\"display_name\":\"" + displayName + "\",\"summary\":\"it\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString())
                .path("capability_id").asString();
    }

    private org.springframework.test.web.servlet.ResultActions uploadVersion(
            String capabilityId, String version, byte[] zip) throws Exception {
        MockMultipartFile file = new MockMultipartFile(
                "file", "archive.zip", "application/zip", zip);
        return mvc.perform(multipart("/api/v1/admin/capabilities/" + capabilityId + "/versions")
                .file(file)
                .param("version", version)
                .header("Authorization", ItAccounts.bearer(operatorToken)));
    }

    private org.springframework.test.web.servlet.ResultActions publish(
            String capabilityId, String version) throws Exception {
        return mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId
                        + "/versions/" + version + "/publish")
                .header("Authorization", ItAccounts.bearer(operatorToken)));
    }

    private static byte[] skillZip(String version, String iconKey) throws IOException {
        String capabilityJson = "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\","
                + "\"version\":\"" + version + "\",\"display_name\":\"demo-skill\""
                + (iconKey == null ? "" : ",\"icon_key\":\"" + iconKey + "\"")
                + "}";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            zip.putNextEntry(new ZipEntry("capability.json"));
            zip.write(capabilityJson.getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
            zip.putNextEntry(new ZipEntry("SKILL.md"));
            zip.write("# demo".getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
        }
        return out.toByteArray();
    }
}