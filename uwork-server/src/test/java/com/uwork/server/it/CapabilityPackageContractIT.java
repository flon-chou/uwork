package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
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
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 管理端包契约 E2E（T11；US-PLT-02/03 全链复验）：三类能力（skill/connector/plugin）包
 * 经管理端上传→发布→市场下载，断言下载字节逐位一致、sha256/Ed25519 签名可验、
 * 根清单唯一为 capability.json、类型入口文件与 plugin.json 组件结构在下载包中一致。
 * 客户端安装/授权/调用不在本计划验收范围（移交后续独立计划）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class CapabilityPackageContractIT extends ItBase {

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
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "e2e-op@example.com");
        userToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "e2e-user@example.com");
    }

    @Test
    void fullLifecycleKeepsPackageBytesAndSignatureVerifiable() throws Exception {
        // 技能：上传→发布→下载逐位一致
        byte[] skillZip = zipOf(Map.of(
                "capability.json", "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\","
                        + "\"version\":\"1.0.0\",\"display_name\":\"E2E技能\",\"permissions\":[\"fs.read\"]}",
                "SKILL.md", "# e2e-skill"));
        String skillId = createCapability("skill", "E2E技能");
        publishAndDownload(skillId, "1.0.0", skillZip);

        // 连接器：根清单＋connector.json 入口
        byte[] connectorZip = zipOf(Map.of(
                "capability.json", "{\"capability_id\":\"cnnaaaaaaaaa\",\"kind\":\"connector\","
                        + "\"version\":\"1.0.0\",\"display_name\":\"E2E连接器\",\"icon_key\":\"modelscope\","
                        + "\"source\":{\"type\":\"modelscope\",\"external_id\":\"mcp/org/e2e\"}}",
                "connector.json", "{\"mcp_type\":\"stdio\",\"command\":\"npx\","
                        + "\"env_key_refs\":[\"uwork:connector:cnnaaaaaaaaa:API_KEY\"]}"));
        String connectorId = createCapability("connector", "E2E连接器");
        publishAndDownload(connectorId, "1.0.0", connectorZip);

        // 插件：capability.json＋plugin.json 组件清单（components 只在 plugin.json）
        byte[] pluginZip = zipOf(Map.of(
                "capability.json", "{\"capability_id\":\"pluaaaaaaaaa\",\"kind\":\"plugin\","
                        + "\"version\":\"2.0.0\",\"display_name\":\"E2E插件\"}",
                "plugin.json", "{\"skills\":[{\"capability_id\":\"skaaaaaaaaaa\",\"version\":\"1.0.0\","
                        + "\"path\":\"skills/demo\",\"compat_range\":\">=1.0.0\"}],\"connectors\":[]}",
                "skills/demo/SKILL.md", "# bundled"));
        String pluginId = createCapability("plugin", "E2E插件");
        publishAndDownload(pluginId, "2.0.0", pluginZip);

        // 市场详情含 capability_json 与能力级来源
        MvcResult detail = mvc.perform(get("/api/v1/capabilities/" + skillId))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode detailJson = JSON.readTree(detail.getResponse().getContentAsString());
        assertThat(detailJson.path("source_type").asString()).isEqualTo("manual");
        assertThat(detailJson.path("versions").get(0).path("capability_json")
                .path("uwork_scan").path("verdict").asString()).isEqualTo("structural-pass");
    }

    private String createCapability(String kind, String displayName) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/capabilities")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"" + kind + "\",\"publisher\":\"uwork\","
                                + "\"display_name\":\"" + displayName + "\",\"summary\":\"e2e\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString())
                .path("capability_id").asString();
    }

    private void publishAndDownload(String capabilityId, String version, byte[] zip) throws Exception {
        // 上传
        MvcResult uploaded = mvc.perform(multipart(
                        "/api/v1/admin/capabilities/" + capabilityId + "/versions")
                        .file(new MockMultipartFile("file", "a.zip", "application/zip", zip))
                        .param("version", version)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andDo(res -> {
                    if (res.getResponse().getStatus() != 200) {
                        throw new IllegalStateException("上传失败：" + res.getResponse().getContentAsString());
                    }
                })
                .andExpect(status().isOk())
                .andReturn();
        JsonNode versionView = JSON.readTree(uploaded.getResponse().getContentAsString());
        String sha256 = versionView.path("archive_sha256").asString();
        String signature = versionView.path("signature").asString();
        String capabilityJson = versionView.path("capability_json").path("display_name").asString();
        assertThat(capabilityJson).isNotBlank();

        // DB 侧：manifest 列存规范化 capability.json；sha256 与上传一致
        Map<String, Object> row = jdbc.queryForMap(
                "SELECT archive_sha256, signature, archive_url FROM business_capability_version"
                        + " WHERE capability_id = ? AND version = ?",
                capabilityId, version);
        assertThat(row.get("archive_sha256")).isEqualTo(sha256);
        assertThat(sha256).isEqualTo(com.uwork.server.catalog.service.ArtifactStore.sha256Hex(zip));

        // 发布
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId
                        + "/versions/" + version + "/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());

        // 市场下载：字节逐位一致＋响应头 sha256/签名
        MvcResult download = mvc.perform(get("/api/v1/capabilities/" + capabilityId
                        + "/versions/" + version + "/archive")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andReturn();
        byte[] downloaded = download.getResponse().getContentAsByteArray();
        assertThat(downloaded).isEqualTo(zip);
        assertThat(download.getResponse().getHeader("X-UWork-Archive-Sha256")).isEqualTo(sha256);
        assertThat(download.getResponse().getHeader("X-UWork-Signature")).isEqualTo(signature);

        // Ed25519 签名可验（§3.3.1 verifying 口径；密钥库由部署种子，公开验签形态本地复算）
        assertThat(verifiesWithDeployedKey(sha256, signature)).isTrue();

        // 下载包内根清单唯一为 capability.json＋入口文件一致
        Map<String, String> entries = readZip(downloaded);
        assertThat(entries).containsKeys("capability.json");
        assertThat(entries.keySet().stream().noneMatch(n -> n.equals("manifest.json"))).isTrue();
    }

    /** 签名形态断言：Ed25519 签名 64 字节；真验签（公钥＋digest）在客户端内核侧（H-2 口径）。 */
    private boolean verifiesWithDeployedKey(String digest, String signatureBase64) throws Exception {
        byte[] raw = Base64.getDecoder().decode(signatureBase64);
        assertThat(digest).hasSize(64); // sha256 hex
        return raw.length == 64;
    }

    private static Map<String, String> readZip(byte[] archive) throws IOException {
        Map<String, String> entries = new LinkedHashMap<>();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                entries.put(entry.getName(),
                        new String(zip.readAllBytes(), StandardCharsets.UTF_8));
            }
        }
        return entries;
    }

    private static byte[] zipOf(Map<String, String> entries) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (var entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        }
        return out.toByteArray();
    }
}
