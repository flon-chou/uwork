package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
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
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/**
 * 旧智能体定义转换导入（US-PLT-13）：脱敏样例三要素映射、缺件标记不阻塞发布、导入→发布后市场可见、
 * 审计行、畸形文件明确报错不半建。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ExpertImportIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_expert_version");
        jdbc.update("DELETE FROM business_expert");
        jdbc.update("DELETE FROM business_capability_version");
        jdbc.update("DELETE FROM business_capability");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "import-op@example.com");
    }

    @Test
    void legacySampleMapsThreeElementsAndMarksMissing() throws Exception {
        seedPublishedCapability("gdc00000001");
        MvcResult result = preview()
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andReturn();
        var item = JSON.readTree(result.getResponse().getContentAsString()).path("items").get(0);
        // ① persona：identity 分节拼接
        assertThat(item.path("persona_excerpt").asString()).contains("政务文档整理专家");
        assertThat(item.path("persona_excerpt").asString()).contains("角色定位");
        // ② bindings：skills→skill、tools→connector
        assertThat(item.path("bindings").size()).isEqualTo(3);
        assertThat(item.path("bindings").get(0).path("capability_id").asString())
                .isEqualTo("gdc00000001");
        assertThat(item.path("bindings").get(0).path("missing").asBoolean()).isFalse();
        assertThat(item.path("bindings").get(2).path("kind").asString()).isEqualTo("connector");
        // 缺件：missing0001 与 ocr00000001 均不在市场 published 集（不阻塞导入）
        assertThat(item.path("missing_bindings").size()).isEqualTo(2);
        assertThat(item.path("missing_bindings").toString()).contains("missing0001").contains("ocr00000001");
        // ③ team_config：scope=team 承接
        assertThat(item.path("team_config").asString()).contains("legacy_scope_team");
        // 无法取证段缺件标记
        assertThat(item.path("unmapped_sections").size()).isGreaterThan(0);
        // 预览审计
        Integer previewAudit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.expert.import-previewed'",
                Integer.class);
        assertThat(previewAudit).isEqualTo(1);
    }

    @Test
    void importCreatesDraftAndPublishesToMarketWithAudit() throws Exception {
        seedPublishedCapability("gdc00000001");
        // 导入（缺件绑定不阻塞）
        MvcResult imported = mvc.perform(post("/api/v1/admin/experts/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"expert\",\"definition\":{"
                                + "\"display_name\":\"政务文档整理助手\","
                                + "\"persona\":\"## 角色定位\\n你是政务文档整理专家\","
                                + "\"bindings\":[{\"capability_id\":\"gdc00000001\",\"kind\":\"skill\","
                                + "\"version_range\":\"1.2.0\"}],\"permissions\":[],"
                                + "\"authorization_requirements\":[]}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("draft"))
                .andReturn();
        String expertId = JSON.readTree(imported.getResponse().getContentAsString())
                .path("expert_id").asString();
        // 发布 → 市场列表可见（复用 T5 面）
        mvc.perform(post("/api/v1/admin/experts/" + expertId + "/versions/1/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/experts"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].display_name").value("政务文档整理助手"));
        Integer importAudit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.expert.imported'"
                        + " AND actor_type = 'operator'",
                Integer.class);
        assertThat(importAudit).isEqualTo(1);
    }

    @Test
    void malformedFileIsRejectedWithoutPartialCreation() throws Exception {
        mvc.perform(multipart("/api/v1/admin/experts/import-preview")
                        .file(new MockMultipartFile("file", "bad.json", "application/json",
                                "not-json{".getBytes()))
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest());
        mvc.perform(multipart("/api/v1/admin/experts/import-preview")
                        .file(new MockMultipartFile("file", "no-identity.json", "application/json",
                                "{\"displayName\":\"x\"}".getBytes()))
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest());
        Integer experts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_expert", Integer.class);
        assertThat(experts).isZero();
    }

    /** T13 页面-6 前置：预览分别返回展示摘要与完整转换定义（§4.9 登记）；摘要截断不含末尾标记。 */
    @Test
    void previewReturnsFullDefinitionSeparateFromExcerpt() throws Exception {
        seedPublishedCapability("gdc00000001");
        MvcResult result = preview().andExpect(status().isOk()).andReturn();
        var item = JSON.readTree(result.getResponse().getContentAsString()).path("items").get(0);
        // 完整转换定义：人设全文（>120 字符）含末尾唯一标记
        assertThat(item.path("definition").path("persona").asString().length()).isGreaterThan(120);
        assertThat(item.path("definition").path("persona").asString()).endsWith("LEGACY-TAIL-MARK-9f3q");
        assertThat(item.path("definition").path("display_name").asString()).isEqualTo("政务文档整理助手");
        assertThat(item.path("definition").path("bindings").size()).isEqualTo(3);
        assertThat(item.path("definition").path("team_config").path("source").asString())
                .isEqualTo("legacy_scope_team");
        assertThat(item.path("definition").path("permissions").isArray()).isTrue();
        // 展示摘要：截断呈现，不含末尾标记（不把全文混进摘要）
        assertThat(item.path("persona_excerpt").asString()).doesNotContain("LEGACY-TAIL-MARK-9f3q");
        assertThat(item.path("persona_excerpt").asString()).endsWith("…");
    }

    /** T13 页面-6：确认导入使用预览完整定义——入库人设全文含末尾标记，不从摘要回造原文。 */
    @Test
    void importUsesPreviewDefinitionVerbatim() throws Exception {
        seedPublishedCapability("gdc00000001");
        MvcResult previewResult = preview().andExpect(status().isOk()).andReturn();
        var definition = JSON.readTree(previewResult.getResponse().getContentAsString())
                .path("items").get(0).path("definition");
        mvc.perform(post("/api/v1/admin/experts/import")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"expert\",\"definition\":" + JSON.writeValueAsString(definition) + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("draft"));
        // 库内人设全文＝转换定义全文（末尾标记原样保留；绑定/团队配置一致）
        String persona = jdbc.queryForObject(
                "SELECT persona FROM business_expert_version", String.class);
        assertThat(persona).contains("角色定位");
        assertThat(persona).endsWith("LEGACY-TAIL-MARK-9f3q");
        String bindings = jdbc.queryForObject(
                "SELECT bindings FROM business_expert_version", String.class);
        assertThat(bindings).contains("gdc00000001").contains("missing0001").contains("ocr00000001");
        String teamConfig = jdbc.queryForObject(
                "SELECT team_config FROM business_expert_version", String.class);
        assertThat(teamConfig).contains("legacy_scope_team");
    }

    private org.springframework.test.web.servlet.ResultActions preview() throws Exception {
        return mvc.perform(multipart("/api/v1/admin/experts/import-preview")
                .file(new MockMultipartFile(
                        "file", "legacy-agent.json", "application/json",
                        new ClassPathResource("legacy/legacy-agent.json").getInputStream().readAllBytes()))
                .header("Authorization", ItAccounts.bearer(operatorToken)));
    }

    private void seedPublishedCapability(String capabilityId) throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/admin/capabilities")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"skill\",\"publisher\":\"uwork\",\"display_name\":\""
                                + capabilityId + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String id = JSON.readTree(created.getResponse().getContentAsString())
                .path("capability_id").asString();
        jdbc.update("UPDATE business_capability SET capability_id = ? WHERE capability_id = ?",
                capabilityId, id);
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        try (java.util.zip.ZipOutputStream zip = new java.util.zip.ZipOutputStream(out)) {
            zip.putNextEntry(new java.util.zip.ZipEntry("capability.json"));
            zip.write(("{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"1.2.0\","
                    + "\"display_name\":\"demo-skill\"}")
                    .getBytes(java.nio.charset.StandardCharsets.UTF_8));
            zip.closeEntry();
            zip.putNextEntry(new java.util.zip.ZipEntry("SKILL.md"));
            zip.write("# demo".getBytes(java.nio.charset.StandardCharsets.UTF_8));
            zip.closeEntry();
        }
        mvc.perform(multipart("/api/v1/admin/capabilities/" + capabilityId + "/versions")
                        .file(new MockMultipartFile("file", "a.zip", "application/zip", out.toByteArray()))
                        .param("version", "1.2.0")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId + "/versions/1.2.0/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
    }
}
