package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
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
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 连接器「导入→发布」HTTP 全链实证（报障根因探针）：手动 MCP 导入落草稿后，
 * 走与界面同一发布端点应能 draft→published（能力级随首发布进 published）。
 * 本探针绿＝服务链通，报障根因在界面发布入口；红＝服务链断点在此暴露。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ConnectorPublishIT extends ItBase {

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
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "cp-op@example.com");
    }

    @Test
    void manualImportThenPublishSucceeds() throws Exception {
        MvcResult imported = mvc.perform(post("/api/v1/admin/capabilities/import/mcp")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .header("Idempotency-Key", "it-cp-stdio")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"transport\":\"stdio\",\"display_name\":\"发布实证MCP\","
                                + "\"command\":\"npx\",\"args\":[\"-y\",\"pkg\"],"
                                + "\"env_keys\":[\"API_KEY\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].status").value("succeeded"))
                .andReturn();
        JsonNode row = JSON.readTree(imported.getResponse().getContentAsString())
                .path("items").get(0);
        String capabilityId = row.path("capability_id").asText();
        String version = row.path("version").asText();
        assertThat(capabilityId).isNotBlank();
        assertThat(version).isNotBlank();
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_capability_version WHERE capability_id = ? AND version = ?",
                String.class, capabilityId, version)).isEqualTo("draft");

        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId
                        + "/versions/" + version + "/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());

        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_capability_version WHERE capability_id = ? AND version = ?",
                String.class, capabilityId, version)).isEqualTo("published");
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_capability WHERE capability_id = ?",
                String.class, capabilityId)).isEqualTo("published");
    }
}