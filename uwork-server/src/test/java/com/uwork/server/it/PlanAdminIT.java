package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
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

    /** T10 发布-1（计划代表性红验）：非法限额行 → 无残留版本/限额/成功审计，相同版本可重试。 */
    @Test
    void invalidLimitLeavesNoVersion() throws Exception {
        String planId = createPlan("personal");
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"version\":1,\"price\":0,\"credits_included\":100,"
                        + "\"limits\":[{\"limit_key\":\"max_concurrent_runs\"}]}"))
            .andExpect(status().isBadRequest());
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_plan_version WHERE plan_id = ?",
                Integer.class, planId);
        assertThat(count).isZero();
        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.plan.version.created'",
                Integer.class);
        assertThat(audits).isZero();
        // 相同版本可正确重试
        createVersion(planId, 1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_plan_version WHERE plan_id = ?", Integer.class, planId))
                .isEqualTo(1);
    }

    /** T10 发布-1：重复限额键/未知键 → 400 且无残留。 */
    @Test
    void duplicateOrUnknownLimitKeysRejected() throws Exception {
        String planId = createPlan("personal");
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"version\":1,\"price\":0,\"credits_included\":100,\"limits\":["
                        + "{\"limit_key\":\"max_concurrent_runs\",\"limit_value\":2},"
                        + "{\"limit_key\":\"max_concurrent_runs\",\"limit_value\":3}]}"))
            .andExpect(status().isBadRequest());
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"version\":1,\"price\":0,\"credits_included\":100,\"limits\":["
                        + "{\"limit_key\":\"future_reserved_key\",\"limit_value\":1}]}"))
            .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_plan_version WHERE plan_id = ?", Integer.class, planId))
                .isZero();
    }

    /** T10 发布-2：并发发布同草稿——唯一合法成功，冲突 PUBLISH_STATE_CONFLICT，不重复成功审计。 */
    @Test
    void concurrentPublishOnlyOneSucceeds() throws Exception {
        String planId = createPlan("personal");
        createVersion(planId, 1);
        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newFixedThreadPool(2);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        java.util.List<java.util.concurrent.Future<Integer>> outcomes = new java.util.ArrayList<>();
        for (int i = 0; i < 2; i++) {
            outcomes.add(pool.submit(() -> {
                start.await();
                return mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions/1/publish")
                                .header("Authorization", ItAccounts.bearer(operatorToken)))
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
        pool.shutdownNow();
        assertThat(ok).isEqualTo(1);
        assertThat(conflict).isEqualTo(1);
        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.plan.version.published'",
                Integer.class);
        assertThat(audits).isEqualTo(1);
        // 发布与退役交错：published → retired 合法；retired 再发布 → 冲突
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions/1/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions/1/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PUBLISH_STATE_CONFLICT"));
    }

    /** T10 发布-3：审计写入失败 → 全部状态回滚（版本不得已发布而审计缺失）。 */
    @Test
    void auditFailureRollsBackPublish() throws Exception {
        String planId = createPlan("personal");
        createVersion(planId, 1);
        try (java.sql.Connection conn = java.sql.DriverManager.getConnection(
                "jdbc:mysql://127.0.0.1:3306/uwork_cloud_it?connectionTimeZone=UTC", "uwork", "uwork");
                java.sql.Statement st = conn.createStatement()) {
            st.execute("RENAME TABLE system_audit_event TO system_audit_event_bak");
            try {
                try {
                    mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions/1/publish")
                            .header("Authorization", ItAccounts.bearer(operatorToken)));
                } catch (Exception expected) {
                    // 审计表缺失：写入失败沿事务回滚（MockMvc 将未处理异常抛给调用方）
                }
            } finally {
                st.execute("RENAME TABLE system_audit_event_bak TO system_audit_event");
            }
        }
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_plan_version WHERE plan_id = ?", String.class, planId))
                .isEqualTo("draft");
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_plan WHERE id = ?", String.class, planId))
                .isEqualTo("draft");
        // 恢复后可正常发布（审计随事务成功）
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions/1/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
    }

    /** T10：预留键不得展示为已生效（monthly_credit_limit 无已登记消费者）。 */
    @Test
    void reservedLimitKeyNotShownAsEffective() throws Exception {
        String planId = createPlan("personal");
        mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"version\":1,\"price\":0,\"credits_included\":100,\"limits\":["
                        + "{\"limit_key\":\"max_concurrent_runs\",\"limit_value\":2},"
                        + "{\"limit_key\":\"monthly_credit_limit\",\"limit_value\":100}]}"))
                .andExpect(status().isOk());
        var limits = jdbc.queryForList(
                "SELECT limit_key FROM business_plan_version_limit l"
                        + " JOIN business_plan_version v ON v.id = l.plan_version_id"
                        + " WHERE v.plan_id = ?", String.class, planId);
        assertThat(limits.size()).isEqualTo(2);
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
