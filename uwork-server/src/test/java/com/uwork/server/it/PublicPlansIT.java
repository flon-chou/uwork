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

/** 公开套餐卡（§5.9 / US-CLI-42 游客判据）：免登录、audience 过滤、版本缓存口径。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PublicPlansIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_plan");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "pubplan-op@example.com");
    }

    @Test
    void publicPlansAnonymousReadableWithCacheAndFilter() throws Exception {
        String personal = createPlan("personal");
        createVersion(personal, 1, 29.9);
        publish(personal, 1);
        String trial = createPlan("trial");
        createVersion(trial, 1, 0);
        publish(trial, 1);
        // 免登录全量
        MvcResult all = mvc.perform(get("/api/v1/public/plans"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andReturn();
        org.assertj.core.api.Assertions.assertThat(all.getResponse().getHeader("Cache-Control"))
                .contains("max-age=60");
        // audience 过滤；版本行含 plan_version_id 下单定位符（整改 F-28：开通向导据此下单）
        mvc.perform(get("/api/v1/public/plans").queryParam("audience", "trial"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].audience").value("trial"))
                .andExpect(jsonPath("$[0].versions[0].plan_version_id").isNotEmpty());
        // 购买引导登录：公开面无下单端点（阶段 4/5），draft 版本不出现
        String draftPlan = createPlan("personal");
        createVersion(draftPlan, 1, 9.9);
        mvc.perform(get("/api/v1/public/plans").queryParam("audience", "personal"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1));
    }

    private String createPlan(String audience) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/plans")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"pub-" + audience + "-" + System.nanoTime()
                                + "\",\"audience\":\"" + audience + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("plan_id").asString();
    }

    private void createVersion(String planId, int version, double price) throws Exception {
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":" + version + ",\"price\":" + price
                                + ",\"credits_included\":1000}"))
                .andExpect(status().isOk());
    }

    private void publish(String planId, int version) throws Exception {
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions/" + version + "/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
    }
}
