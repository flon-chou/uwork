package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.ObjectMapper;

/** 套餐当前商品配置、乐观锁、固定席位与唯一在售体验套餐。 */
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
        ItPlans.clear(jdbc);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "plan-op@example.com");
    }

    @Test
    void createPlanStoresCommercialFieldsWithoutVersionOrLimits() throws Exception {
        Map<String, Object> body = planBody("personal");
        body.put("name", "个人月付");
        body.put("status", "disabled");
        MvcResult result = createPlanAction(body)
                .andExpect(jsonPath("$.config_version").value(1))
                .andExpect(jsonPath("$.code").isNotEmpty())
                .andExpect(jsonPath("$.name").value("个人月付"))
                .andExpect(jsonPath("$.price").value(29.9))
                .andExpect(jsonPath("$.currency").value("CNY"))
                .andExpect(jsonPath("$.versions").doesNotExist())
                .andExpect(jsonPath("$.limits").doesNotExist())
                .andReturn();
        String planId = JSON.readTree(result.getResponse().getContentAsString()).path("plan_id").asString();
        Map<String, Object> stored = jdbc.queryForMap(
                "SELECT code, name, status, price, billing_cycle, credits_included, bonus_credits,"
                        + " validity_days, seat_count, config_version FROM business_plan WHERE id = ?",
                planId);
        assertThat(stored.get("status")).isEqualTo("disabled");
        assertThat(((BigDecimal) stored.get("price")).compareTo(new BigDecimal("29.90"))).isZero();
        assertThat(((BigDecimal) stored.get("credits_included")).intValue()).isEqualTo(3000);
        assertThat(stored.get("config_version")).isEqualTo(1);
    }

    @Test
    void updateIncrementsConfigVersionAndStoresOnlyCurrentValues() throws Exception {
        String planId = createPlan(planBody("personal"));
        mvc.perform(patch("/api/v1/admin/plans/" + planId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":1,\"name\":\"个人新月付\","
                                + "\"price\":39.9,\"status\":\"active\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.config_version").value(2))
                .andExpect(jsonPath("$.name").value("个人新月付"))
                .andExpect(jsonPath("$.price").value(39.9))
                .andExpect(jsonPath("$.status").value("active"));
        assertThat(jdbc.queryForObject(
                "SELECT config_version FROM business_plan WHERE id = ?", Integer.class, planId))
                .isEqualTo(2);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.plan.updated'",
                Integer.class))
                .isEqualTo(1);
    }

    @Test
    void staleOrMissingConfigVersionIsRejected() throws Exception {
        String planId = createPlan(planBody("personal"));
        mvc.perform(patch("/api/v1/admin/plans/" + planId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":0,\"price\":39.9}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PLAN_CONFIG_CHANGED"));
        mvc.perform(patch("/api/v1/admin/plans/" + planId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"price\":39.9}"))
                .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject(
                "SELECT price FROM business_plan WHERE id = ?", BigDecimal.class, planId))
                .isEqualByComparingTo("29.90");
    }

    @Test
    void seatsAreRequiredOnlyForOrganizationPlans() throws Exception {
        Map<String, Object> organization = planBody("organization");
        organization.remove("seat_count");
        mvc.perform(post("/api/v1/admin/plans")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSON.writeValueAsString(organization)))
                .andExpect(status().isBadRequest());
        Map<String, Object> personal = planBody("personal");
        personal.put("seat_count", 5);
        mvc.perform(post("/api/v1/admin/plans")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSON.writeValueAsString(personal)))
                .andExpect(status().isBadRequest());
        String organizationId = createPlan(planBody("organization"));
        mvc.perform(patch("/api/v1/admin/plans/" + organizationId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":1,\"seat_count\":8}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.seat_count").value(8));
    }

    @Test
    void onlyOneTrialPlanCanBeActive() throws Exception {
        Map<String, Object> first = planBody("trial");
        first.put("status", "active");
        String firstId = createPlan(first);
        Map<String, Object> second = planBody("trial");
        second.put("status", "active");
        mvc.perform(post("/api/v1/admin/plans")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSON.writeValueAsString(second)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORDER_INVALID_STATE"));
        String secondId = createPlan(planBody("trial"));
        mvc.perform(patch("/api/v1/admin/plans/" + secondId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":1,\"status\":\"active\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORDER_INVALID_STATE"));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_plan WHERE audience = 'trial' AND status = 'active'",
                Integer.class))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_plan WHERE id = ?", String.class, firstId))
                .isEqualTo("active");
    }

    @Test
    void concurrentTrialActivationAllowsOnlyOneSuccess() throws Exception {
        String firstId = createPlan(planBody("trial"));
        String secondId = createPlan(planBody("trial"));
        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newFixedThreadPool(2);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        java.util.List<java.util.concurrent.Future<Integer>> outcomes = new java.util.ArrayList<>();
        try {
            for (String planId : java.util.List.of(firstId, secondId)) {
                outcomes.add(pool.submit(() -> {
                    start.await();
                    return mvc.perform(patch("/api/v1/admin/plans/" + planId)
                                    .header("Authorization", ItAccounts.bearer(operatorToken))
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content("{\"expected_config_version\":1,\"status\":\"active\"}"))
                            .andReturn().getResponse().getStatus();
                }));
            }
            start.countDown();
            int ok = 0;
            int conflict = 0;
            for (var future : outcomes) {
                int status = future.get(30, java.util.concurrent.TimeUnit.SECONDS);
                if (status == 200) {
                    ok++;
                } else if (status == 409) {
                    conflict++;
                }
            }
            assertThat(ok).isEqualTo(1);
            assertThat(conflict).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_plan WHERE audience = 'trial' AND status = 'active'",
                Integer.class))
                .isEqualTo(1);
    }

    @Test
    void databaseRejectsSecondActiveTrialPlan() throws Exception {
        Map<String, Object> first = planBody("trial");
        first.put("status", "active");
        createPlan(first);
        assertThatThrownBy(() -> jdbc.update(
                "INSERT INTO business_plan (id, code, name, audience, status, price, currency,"
                        + " billing_cycle, credits_included, bonus_credits, validity_days, seat_count,"
                        + " config_version) VALUES (?, ?, ?, 'trial', 'active', 0, 'CNY', 'one_time',"
                        + " 1000, 0, 30, NULL, 1)",
                "secondtrial1", "second-trial-code", "第二个体验套餐"))
                .isInstanceOf(org.springframework.dao.DataAccessException.class)
                .hasMessageContaining("uq_plan_active_trial");
    }

    @Test
    void trialPlanStoresOnlyGrantFieldsAndLegacyVersionRouteIsRemoved() throws Exception {
        String planId = createPlan(planBody("trial"));
        Map<String, Object> stored = jdbc.queryForMap(
                "SELECT price, currency, billing_cycle, credits_included, bonus_credits,"
                        + " validity_days, seat_count FROM business_plan WHERE id = ?",
                planId);
        assertThat((BigDecimal) stored.get("price")).isEqualByComparingTo("0");
        assertThat(stored.get("currency")).isEqualTo("CNY");
        assertThat(stored.get("billing_cycle")).isEqualTo("one_time");
        assertThat((BigDecimal) stored.get("bonus_credits")).isEqualByComparingTo("0");
        assertThat(stored.get("seat_count")).isNull();
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":1,\"price\":0,\"credits_included\":1000}"))
                .andExpect(status().isNotFound());
    }

    @Test
    void audience创建后不可修改() throws Exception {
        String planId = createPlan(planBody("personal"));
        mvc.perform(patch("/api/v1/admin/plans/" + planId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":1,\"audience\":\"organization\","
                                + "\"seat_count\":5}"))
                .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject(
                "SELECT audience FROM business_plan WHERE id = ?", String.class, planId))
                .isEqualTo("personal");
        assertThat(jdbc.queryForObject(
                "SELECT config_version FROM business_plan WHERE id = ?", Integer.class, planId))
                .isEqualTo(1);
    }

    @Test
    void 已有商业引用的计费周期不可修改_未售套餐可修改() throws Exception {
        String soldPlanId = createPlan(planBody("personal"));
        ItPlans.insertSnapshot(jdbc, "ps00000adcy1", soldPlanId);
        ItPlans.insertSubscription(jdbc, "sb00000adcy1", "account", "acct0000adcy", "ps00000adcy1");
        mvc.perform(patch("/api/v1/admin/plans/" + soldPlanId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":1,\"billing_cycle\":\"yearly\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORDER_INVALID_STATE"));
        assertThat(jdbc.queryForObject(
                "SELECT billing_cycle FROM business_plan WHERE id = ?", String.class, soldPlanId))
                .isEqualTo("monthly");

        String unsoldPlanId = createPlan(planBody("personal"));
        mvc.perform(patch("/api/v1/admin/plans/" + unsoldPlanId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":1,\"billing_cycle\":\"yearly\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.billing_cycle").value("yearly"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"versions", "limit_key", "limits", "seats", "plan_version_id", "version"})
    void 创建与编辑严格拒绝旧套餐字段(String field) throws Exception {
        Map<String, Object> create = planBody("personal");
        create.put(field, "versions".equals(field) || "limits".equals(field)
                ? java.util.List.of() : "legacy");
        mvc.perform(post("/api/v1/admin/plans")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSON.writeValueAsString(create)))
                .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_plan", Integer.class)).isZero();

        String planId = createPlan(planBody("personal"));
        Map<String, Object> update = new LinkedHashMap<>();
        update.put("expected_config_version", 1);
        update.put(field, "versions".equals(field) || "limits".equals(field)
                ? java.util.List.of() : "legacy");
        mvc.perform(patch("/api/v1/admin/plans/" + planId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSON.writeValueAsString(update)))
                .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject(
                "SELECT config_version FROM business_plan WHERE id = ?", Integer.class, planId))
                .isEqualTo(1);
    }

    private Map<String, Object> planBody(String audience) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("name", "IT套餐-" + audience);
        body.put("audience", audience);
        if ("trial".equals(audience)) {
            body.put("credits_included", 1000);
            body.put("validity_days", 30);
        } else {
            body.put("price", 29.9);
            body.put("billing_cycle", "monthly");
            body.put("credits_included", 3000);
            body.put("bonus_credits", 300);
            body.put("validity_days", 365);
            if ("organization".equals(audience)) {
                body.put("seat_count", 5);
            }
        }
        return body;
    }

    private org.springframework.test.web.servlet.ResultActions createPlanAction(Map<String, Object> body)
            throws Exception {
        return mvc.perform(post("/api/v1/admin/plans")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content(JSON.writeValueAsString(body)))
                .andExpect(status().isOk());
    }

    private String createPlan(Map<String, Object> body) throws Exception {
        MvcResult result = createPlanAction(body).andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("plan_id").asString();
    }
}
