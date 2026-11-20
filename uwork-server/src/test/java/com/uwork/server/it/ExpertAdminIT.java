package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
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
import com.uwork.server.mail.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/**
 * 专家定义发布管理面（US-PLT-04 后端）：版本化发布流 draft→publish→retire；
 * 同 definition_version 重复发布拒绝（uq_expert_version 红验）；审计行；operator 收口。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ExpertAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String PERSONA = "PERSONA-BODY-MARKER 你是政务文档整理专家";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_expert_version");
        jdbc.update("DELETE FROM business_expert");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "expert-op@example.com");
    }

    @Test
    void versionedPublishFlowWithAudit() throws Exception {
        String expertId = createExpert();
        // 首版发布
        publish(expertId, 1).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("published"));
        // 新版本草稿（PUT definitions）
        mvc.perform(put("/api/v1/admin/experts/" + expertId + "/definitions")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(definitionBody("v2 persona")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.definition_version").value(2))
                .andExpect(jsonPath("$.status").value("draft"))
                .andExpect(jsonPath("$.definition_hash").isString());
        publish(expertId, 2).andExpect(status().isOk());
        // 审计行：创建/新版本/两次发布
        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE actor_type = 'operator'"
                        + " AND action LIKE 'admin.expert%'",
                Integer.class);
        assertThat(audits).isEqualTo(4);
        // 列表（管理面）含两版本
        mvc.perform(get("/api/v1/admin/experts")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1));
    }

    @Test
    void duplicateVersionPublishRejected() throws Exception {
        String expertId = createExpert();
        publish(expertId, 1).andExpect(status().isOk());
        // 同 definition_version 重复发布 → 400（红验：uq_expert_version 版本不可变；§4.9 无版本级退役端点）
        publish(expertId, 1).andExpect(status().isBadRequest());
        // 新版本正常发布
        mvc.perform(put("/api/v1/admin/experts/" + expertId + "/definitions")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(definitionBody("v2 persona")))
                .andExpect(status().isOk());
        publish(expertId, 2).andExpect(status().isOk());
    }

    @Test
    void retireHidesFromMarket() throws Exception {
        String expertId = createExpert();
        publish(expertId, 1).andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/experts/" + expertId + "/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("retired"));
        mvc.perform(get("/api/v1/experts"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(0));
        Integer retireAudit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.expert.retired'"
                        + " AND actor_type = 'operator'",
                Integer.class);
        assertThat(retireAudit).isEqualTo(1);
    }

    @Test
    void adminEndpointsRequireOperator() throws Exception {
        mvc.perform(get("/api/v1/admin/experts"))
                .andExpect(status().isUnauthorized());
    }

    private String createExpert() throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/experts")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"" + "kind\":\"expert\",\"display_name\":\"政务文档整理\","
                                + "\"publisher\":\"uwork\",\"persona\":\"" + PERSONA + "\","
                                + "\"bindings\":[{\"capability_id\":\"cap1\",\"kind\":\"skill\","
                                + "\"version_range\":\">=1.0.0\"},{\"capability_id\":\"cap1\","
                                + "\"kind\":\"skill\"}],\"permissions\":[\"fs.read\"],"
                                + "\"authorization_requirements\":[],\"team_config\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("draft"))
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString())
                .path("expert_id").asString();
    }

    private org.springframework.test.web.servlet.ResultActions publish(
            String expertId, int version) throws Exception {
        return mvc.perform(post("/api/v1/admin/experts/" + expertId + "/versions/" + version
                        + "/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)));
    }

    private static String definitionBody(String persona) {
        return "{\"persona\":\"" + persona + "\",\"bindings\":[],\"permissions\":[],"
                + "\"authorization_requirements\":[],\"team_config\":null}";
    }
}
