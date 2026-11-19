package com.uwork.server.it;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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
import com.uwork.server.mail.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/** 套餐管理面（US-PLT-09 后端）：全要素＋限额行、状态流转、已发布版本修改拒绝（红验）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PlanAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_plan");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "plan-op@example.com");
    }

    @Test
    void versionFullElementsAndLimitRows() throws Exception {
        String planId = createPlan("personal");
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":1,\"price\":29.9,\"billing_cycle\":\"monthly\","
                                + "\"credits_included\":3000,\"bonus_credits\":300,\"validity_days\":365,"
                                + "\"limits\":[{\"limit_key\":\"max_concurrent_runs\",\"limit_value\":2},"
                                + "{\"limit_key\":\"allowed_model:model-a\",\"limit_value\":1}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("draft"))
                .andExpect(jsonPath("$.credits_included").value(3000))
                .andExpect(jsonPath("$.limits.length()").value(2));
        publish(planId, 1).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("published"))
                .andExpect(jsonPath("$.published_at").isString());
        Integer limitRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_plan_version_limit WHERE plan_version_id ="
                        + " (SELECT id FROM business_plan_version WHERE plan_id = ? AND version = 1)",
                Integer.class, planId);
        org.assertj.core.api.Assertions.assertThat(limitRows).isEqualTo(2);
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE actor_type = 'operator'"
                        + " AND action LIKE 'admin.plan%'",
                Integer.class);
        org.assertj.core.api.Assertions.assertThat(audit).isEqualTo(3);
    }

    @Test
    void publishedVersionModificationRejected() throws Exception {
        String planId = createPlan("trial");
        createVersion(planId, 1);
        publish(planId, 1).andExpect(status().isOk());
        // 已发布版本原地修改 → PLAN_VERSION_IMMUTABLE（红验）
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":1,\"price\":0,\"credits_included\":500}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PLAN_VERSION_IMMUTABLE"));
        // 新建版本正常
        createVersion(planId, 2).andExpect(status().isOk());
    }

    @Test
    void publicPlansListingAndRetirement() throws Exception {
        String planId = createPlan("personal");
        createVersion(planId, 1);
        publish(planId, 1);
        // 免登录在售卡
        mvc.perform(get("/api/v1/public/plans"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].plan_id").value(planId))
                .andExpect(jsonPath("$[0].versions[0].price").value(29.9));
        // retired 版本不出现
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions/1/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/public/plans"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(0));
    }

    private String createPlan(String audience) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/plans")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"it-" + audience + "-" + System.nanoTime()
                                + "\",\"audience\":\"" + audience + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("plan_id").asString();
    }

    private org.springframework.test.web.servlet.ResultActions createVersion(
            String planId, int version) throws Exception {
        return mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":" + version
                                + ",\"price\":29.9,\"credits_included\":3000}"));
    }

    private org.springframework.test.web.servlet.ResultActions publish(
            String planId, int version) throws Exception {
        return mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions/" + version + "/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)));
    }
}
