package com.uwork.server.it;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.catalog.service.ArtifactSigner;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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
import tools.jackson.databind.ObjectMapper;

/** 市场消费面（§3.17）：draft/retired 不可见（CAPABILITY_NOT_FOUND）、kind 过滤分页、下载登录态。 */
@Tag("it")
@SpringBootTest(properties = "uwork.artifacts.signing-key=MC4CAQAwBQYDK2VwBCIEIBAhmt9vDAZXIyxOXTZ+nqXQRA8ESfkb/W7Eh0vm6QTW")
@AutoConfigureMockMvc
class CapabilityMarketIT extends ItBase {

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
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "market-op@example.com");
        userToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "market-user@example.com");
    }

    @Test
    void draftCapabilityAndVersionsAreInvisibleUntilPublished() throws Exception {
        String capabilityId = createCapability("connector");
        upload(capabilityId, "connector", "1.0.0");
        // draft 能力与版本均不可见
        mvc.perform(get("/api/v1/capabilities"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(0));
        mvc.perform(get("/api/v1/capabilities/" + capabilityId))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("CAPABILITY_NOT_FOUND"));
        publish(capabilityId, "1.0.0");
        mvc.perform(get("/api/v1/capabilities/" + capabilityId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.versions[0].version").value("1.0.0"));
        // 版本退役后从版本列表消失
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId + "/versions/1.0.0/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/capabilities/" + capabilityId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.versions.length()").value(0));
    }

    @Test
    void kindFilterAndPagination() throws Exception {
        String skill = createCapability("skill");
        upload(skill, "skill", "1.0.0");
        publish(skill, "1.0.0");
        String plugin = createCapability("plugin");
        upload(plugin, "plugin", "1.0.0");
        publish(plugin, "1.0.0");
        mvc.perform(get("/api/v1/capabilities?kind=skill"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].kind").value("skill"));
        mvc.perform(get("/api/v1/capabilities?page=0&size=1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.size").value(1))
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.total").value(2));
    }

    @Test
    void archiveDownloadRequiresLoginAndPublishedVersion() throws Exception {
        String capabilityId = createCapability("skill");
        upload(capabilityId, "skill", "1.0.0");
        publish(capabilityId, "1.0.0");
        // 无凭证 401
        mvc.perform(get("/api/v1/capabilities/" + capabilityId + "/versions/1.0.0/archive"))
                .andExpect(status().isUnauthorized());
        // 未发布版本 404
        upload(capabilityId, "skill", "2.0.0");
        mvc.perform(get("/api/v1/capabilities/" + capabilityId + "/versions/2.0.0/archive")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("CAPABILITY_NOT_FOUND"));
        // 登录态下载成功（头断言在 AdminIT 旅程 A；此处只验证鉴权语义）
        mvc.perform(get("/api/v1/capabilities/" + capabilityId + "/versions/1.0.0/archive")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk());
    }

    /** H-2 云端半边：消费面完整下发 signature＋archive_sha256（内核凭此做 Ed25519 验签）。 */
    @Test
    void 消费面完整下发签名与摘要() throws Exception {
        String capabilityId = createCapability("skill");
        String version = "1.0.0";
        upload(capabilityId, "skill", version);
        publish(capabilityId, version);
        var record = jdbc.queryForMap(
                "SELECT archive_sha256, signature FROM business_capability_version"
                        + " WHERE capability_id = ? AND version = ?",
                capabilityId,
                version);
        // 详情版本 DTO：signature 与库行一致（非仅非空断言），摘要同源
        mvc.perform(get("/api/v1/capabilities/" + capabilityId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.versions[0].signature").value(record.get("signature")))
                .andExpect(jsonPath("$.versions[0].archive_sha256")
                        .value(record.get("archive_sha256")));
        // 列表版本摘要同源（versionSummary 单一映射）
        mvc.perform(get("/api/v1/capabilities"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].versions[0].signature")
                        .value(record.get("signature")));
        // 下载响应头：sha256＋signature 完整下发且与库一致（客户端主进程转交内核验签）
        var response = mvc.perform(get("/api/v1/capabilities/" + capabilityId
                        + "/versions/" + version + "/archive")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andReturn().getResponse();
        assertThat(response.getHeader("X-UWork-Archive-Sha256"))
                .isEqualTo(record.get("archive_sha256"));
        assertThat(response.getHeader("X-UWork-Signature"))
                .isEqualTo(record.get("signature"));
    }

    /** 消费面分类下发（2026-12-25）：市场列表下发 category_code；分类字典读面出已发布分类。 */
    @Test
    void 消费面下发分类与分类字典读面() throws Exception {
        String capabilityId = createCapability("skill");
        upload(capabilityId, "skill", "1.0.0");
        publish(capabilityId, "1.0.0");
        jdbc.update(
                "UPDATE business_capability SET category_code = ? WHERE capability_id = ?",
                "product-design",
                capabilityId);
        mvc.perform(get("/api/v1/capabilities"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].category_code").value("product-design"));
        mvc.perform(get("/api/v1/capability-categories").param("kind", "skill"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.categories[0].code").value("product-design"))
                .andExpect(jsonPath("$.categories[0].label").value("产品设计"));
    }

    /** T11 制品-3：固定测试密钥签名可被正确公钥验证；两把密钥签名不同；错误格式/缺钥路径不泄露密钥。 */
    @Test
    void artifactSignatureVerifiableAndKeyConfidential() throws Exception {
        String capabilityId = createCapability("skill");
        String version = "1.0.0";
        upload(capabilityId, "skill", version);
        publish(capabilityId, version);
        // 真实下载内容与落库摘要一致（非只断言 sha256 非空）
        byte[] downloaded = mvc.perform(get("/api/v1/capabilities/" + capabilityId
                        + "/versions/" + version + "/archive")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsByteArray();
        var record = jdbc.queryForMap(
                "SELECT archive_sha256, archive_url, signature FROM business_capability_version"
                        + " WHERE capability_id = ? AND version = ?",
                capabilityId,
                version);
        assertThat(DigestUtil.sha256Hex(downloaded))
                .isEqualTo(record.get("archive_sha256"));
        // 正确公钥可验历史签名（对 sha256 摘要的 Ed25519 detached 签名）
        byte[] privBytes = java.util.Base64.getDecoder().decode(
                "MC4CAQAwBQYDK2VwBCIEIBAhmt9vDAZXIyxOXTZ+nqXQRA8ESfkb/W7Eh0vm6QTW");
        byte[] pubBytes = java.util.Base64.getDecoder().decode(
                "MCowBQYDK2VwAyEAp2+R+NfwBmmZ6zQOF94L7G/4YfNu2tAprgfhFDtzPiE=");
        var keyFactory = java.security.KeyFactory.getInstance("Ed25519");
        var privateKey = keyFactory.generatePrivate(new java.security.spec.PKCS8EncodedKeySpec(privBytes));
        var publicKey = keyFactory.generatePublic(new java.security.spec.X509EncodedKeySpec(pubBytes));
        var verifier = java.security.Signature.getInstance("Ed25519");
        verifier.initVerify(publicKey);
        verifier.update(hexToBytes((String) record.get("archive_sha256")));
        assertThat(verifier.verify(java.util.Base64.getDecoder()
                .decode((String) record.get("signature")))).isTrue();
        // 两把独立密钥：同摘要签名不同
        var signerA = new com.uwork.server.catalog.service.ArtifactSigner(
                "MC4CAQAwBQYDK2VwBCIEIBAhmt9vDAZXIyxOXTZ+nqXQRA8ESfkb/W7Eh0vm6QTW");
        var signerB = new com.uwork.server.catalog.service.ArtifactSigner(
                "MC4CAQAwBQYDK2VwBCIEIO8tJztw30HWDQhx1jbSwU3Q/uHQA+pC/TMsBGaBdgFS");
        String digest = (String) record.get("archive_sha256");
        assertThat(signerA.signDigest(digest)).isNotEqualTo(signerB.signDigest(digest));
        // 重启（新实例）同密钥签名稳定
        assertThat(new com.uwork.server.catalog.service.ArtifactSigner(
                "MC4CAQAwBQYDK2VwBCIEIBAhmt9vDAZXIyxOXTZ+nqXQRA8ESfkb/W7Eh0vm6QTW")
                .signDigest(digest)).isEqualTo(signerA.signDigest(digest));
        // 错误格式：明确失败且异常/日志不回显密钥材料
        String malformed = "not-a-valid-key-材料";
        String message = assertThrows(IllegalStateException.class,
                () -> new com.uwork.server.catalog.service.ArtifactSigner(malformed)).getMessage();
        assertThat(message).doesNotContain(malformed);
    }

    /** 制品对象缺失：归档下载与内容预览均 500＋CAPABILITY_ARTIFACT_MISSING（detail 不回显存储路径）。 */
    @Test
    void missingArtifactReturns500WithDedicatedCode() throws Exception {
        String capabilityId = createCapability("skill");
        upload(capabilityId, "skill", "1.0.0");
        publish(capabilityId, "1.0.0");
        String archiveUrl = jdbc.queryForObject(
                "SELECT archive_url FROM business_capability_version"
                        + " WHERE capability_id = ? AND version = '1.0.0'",
                String.class, capabilityId);
        java.nio.file.Files.delete(java.nio.file.Path.of("target/it-artifacts").resolve(archiveUrl));

        mvc.perform(get("/api/v1/capabilities/" + capabilityId + "/versions/1.0.0/archive")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value("CAPABILITY_ARTIFACT_MISSING"))
                .andExpect(jsonPath("$.detail").value("制品文件缺失：" + capabilityId + "@1.0.0"));

        mvc.perform(get("/api/v1/capabilities/" + capabilityId + "/versions/1.0.0/content"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value("CAPABILITY_ARTIFACT_MISSING"));
    }

    private static byte[] hexToBytes(String hex) {
        byte[] out = new byte[hex.length() / 2];
        for (int i = 0; i < out.length; i++) {
            out[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return out;
    }

    private String createCapability(String kind) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/capabilities")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"" + kind + "\",\"publisher\":\"uwork\","
                                + "\"display_name\":\"demo\",\"summary\":\"it\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString())
                .path("capability_id").asString();
    }

    private void upload(String capabilityId, String kind, String version) throws Exception {
        String manifest = "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"" + kind
                + "\",\"version\":\"" + version + "\",\"display_name\":\"demo\"}";
        // 直接构造合法 zip（capability.json＋按 kind 的类型入口文件；插件入口含组件清单）
        String entryFile = switch (kind) {
            case "connector" -> "connector.json";
            case "plugin" -> "plugin.json";
            default -> "SKILL.md";
        };
        String entryContent = "# demo";
        if ("plugin".equals(kind)) {
            entryContent = "{\"$schema\":\"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json\","
                    + "\"name\":\"demo-plugin\"}";
        }
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        try (java.util.zip.ZipOutputStream zip = new java.util.zip.ZipOutputStream(out)) {
            zip.putNextEntry(new java.util.zip.ZipEntry("capability.json"));
            zip.write(manifest.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            zip.closeEntry();
            zip.putNextEntry(new java.util.zip.ZipEntry(entryFile));
            zip.write(entryContent.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            zip.closeEntry();
        }
        mvc.perform(multipart("/api/v1/admin/capabilities/" + capabilityId + "/versions")
                        .file(new MockMultipartFile("file", "a.zip", "application/zip", out.toByteArray()))
                        .param("version", version)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
    }

    private void publish(String capabilityId, String version) throws Exception {
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId + "/versions/" + version
                        + "/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
    }
}
