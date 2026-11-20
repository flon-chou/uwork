package com.uwork.server.it;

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
import com.uwork.server.mail.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/** 市场消费面（§3.17）：draft/retired 不可见（CAPABILITY_NOT_FOUND）、kind 过滤分页、下载登录态。 */
@Tag("it")
@SpringBootTest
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
        String manifest = "{\"kind\":\"" + kind + "\",\"name\":\"demo\",\"version\":\"" + version + "\"}";
        // 直接构造合法 zip（manifest＋内容；插件补 components）
        if ("plugin".equals(kind)) {
            manifest = "{\"kind\":\"plugin\",\"name\":\"demo\",\"version\":\"" + version
                    + "\",\"components\":{\"skills\":[],\"connectors\":[]}}";
        }
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        try (java.util.zip.ZipOutputStream zip = new java.util.zip.ZipOutputStream(out)) {
            zip.putNextEntry(new java.util.zip.ZipEntry("manifest.json"));
            zip.write(manifest.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            zip.closeEntry();
            zip.putNextEntry(new java.util.zip.ZipEntry("SKILL.md"));
            zip.write("# demo".getBytes(java.nio.charset.StandardCharsets.UTF_8));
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
