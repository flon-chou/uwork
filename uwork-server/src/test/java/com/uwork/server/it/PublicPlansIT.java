package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.util.LinkedHashMap;
import java.util.Map;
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
import tools.jackson.databind.ObjectMapper;

/** 公开套餐免登录返回当前在售商品配置，不暴露运营版本或限额。 */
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
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM system_exchange_ratio");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "pubplan-op@example.com");
        mvc.perform(put("/api/v1/admin/exchange-ratio")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ratio\":1000}"))
                .andExpect(status().isOk());
    }

    @Test
    void activePlansAreAnonymousReadableWithFlatCurrentConfig() throws Exception {
        String personal = createPlan("personal", "active");
        String trial = createPlan("trial", "active");
        createPlan("personal", "disabled");
        MvcResult all = mvc.perform(get("/api/v1/public/plans"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].config_version").value(1))
                .andExpect(jsonPath("$[0].versions").doesNotExist())
                .andExpect(jsonPath("$[0].plan_version_id").doesNotExist())
                .andExpect(jsonPath("$[0].limits").doesNotExist())
                .andReturn();
        assertThat(all.getResponse().getHeader("Cache-Control")).contains("max-age=60");
        mvc.perform(get("/api/v1/public/plans").queryParam("audience", "trial"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].plan_id").value(trial))
                .andExpect(jsonPath("$[0].price").value(0))
                .andExpect(jsonPath("$[0].credits_included").value(1000));
        mvc.perform(get("/api/v1/public/plans").queryParam("audience", "personal"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].plan_id").value(personal))
                .andExpect(jsonPath("$[0].price").value(29.9));
    }

    @Test
    void planEditChangesPublicConfigVersionWithoutVersionRows() throws Exception {
        String planId = createPlan("personal", "active");
        mvc.perform(patch("/api/v1/admin/plans/" + planId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":1,\"price\":39.9}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.config_version").value(2));
        mvc.perform(get("/api/v1/public/plans"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].plan_id").value(planId))
                .andExpect(jsonPath("$[0].config_version").value(2))
                .andExpect(jsonPath("$[0].price").value(39.9))
                .andExpect(jsonPath("$[0].versions").doesNotExist());
    }

    private String createPlan(String audience, String statusValue) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("name", "公开套餐-" + audience);
        body.put("audience", audience);
        body.put("status", statusValue);
        if ("trial".equals(audience)) {
            body.put("credits_included", 1000);
            body.put("validity_days", 30);
        } else {
            body.put("price", 29.9);
            body.put("billing_cycle", "monthly");
            body.put("credits_included", 3000);
        }
        MvcResult result = mvc.perform(post("/api/v1/admin/plans")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSON.writeValueAsString(body)))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("plan_id").asString();
    }
}
