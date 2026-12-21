package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/**
 * V-终验剧本（运营端双入口计划 §7；IT 层执行，真机浏览器走查剔除登记移交）：
 * 净库 → 服务启动自动迁移建库 → 首个运营账号经运营入口登录 → 改密 → 授权一个新注册账号 →
 * 新运营账号登录可管 → 回收其角色后管理端 403。
 *
 * <p>本类独占一份 Spring 上下文缓存键：逐表清空后上下文在此首次启动，由 Flyway 自动配置建库
 * （与部署形态同路径，而非预先调好的库）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
@TestPropertySource(properties = {
    "uwork.it.context=ops-console-acceptance-flow",
    "spring.flyway.placeholders.commercial_reset_authorized=true",
    "spring.flyway.placeholders.model_level_reset_authorized=true"
})
class OpsConsoleFlowIT {

    private static final String SEED_ACCOUNT_ID = "ops000000001";
    private static final String SEED_EMAIL = "super@uwork.io";
    private static final String SEED_PASSWORD = "UWork@2026";
    private static final String NEW_PASSWORD = "Ops-First-2026";
    private static final String ACCOUNTS = "/api/v1/admin/accounts";
    private static final ObjectMapper JSON = new ObjectMapper();

    /** 净库等价：清空全部表（含迁移历史），交由上下文启动时的自动迁移重建。 */
    @BeforeAll
    static void cleanDatabase() throws Exception {
        ItDatabase.dropAllTables();
    }

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @Autowired DevLogMailSender mailBox;

    @Test
    void acceptanceFlowFromCleanDatabase() throws Exception {
        // 0. 净库建库：服务启动自动迁移应用类路径迁移链全量（期望=V{N}__*.sql 动态解析，
        //    不硬编码最高版本，新增迁移自动纳入防滞后）；仅首个运营账号一个账号、无套餐
        assertThat(
                        jdbc.queryForList(
                                "SELECT version FROM flyway_schema_history WHERE success = TRUE"
                                        + " ORDER BY installed_rank",
                                Integer.class))
                .containsExactlyElementsOf(ItDatabase.expectedMigrationVersions());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_account", Integer.class))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_plan", Integer.class)).isZero();

        // 1. 首个运营账号经运营入口登录（签发 admin 会话域）
        String seedToken = adminLoginOk(SEED_EMAIL, SEED_PASSWORD);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT channel FROM business_auth_session WHERE account_id = ?",
                                String.class,
                                SEED_ACCOUNT_ID))
                .isEqualTo("admin");
        mvc.perform(get(ACCOUNTS).header("Authorization", ItAccounts.bearer(seedToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].primary_email").value(SEED_EMAIL));

        // 2. 改密：旧密码登录即拒、新密码可登；当前会话不强制失效（最小闭环）
        mvc.perform(put("/api/v1/admin/me/password")
                        .header("Authorization", ItAccounts.bearer(seedToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"old_password\":\"" + SEED_PASSWORD + "\",\"new_password\":\""
                                + NEW_PASSWORD + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.password_changed").value(true));
        adminLogin(SEED_EMAIL, SEED_PASSWORD).andExpect(status().isUnauthorized());
        mvc.perform(get(ACCOUNTS).header("Authorization", ItAccounts.bearer(seedToken)))
                .andExpect(status().isOk());

        // 3. 新密码重新登录，授权一个新注册账号为运营
        String operatorToken = adminLoginOk(SEED_EMAIL, NEW_PASSWORD);
        String aliceEmail = "flow-alice@example.com";
        ItAccounts.registerAndLogin(mvc, mailBox, aliceEmail);
        String aliceId = accountIdOf(aliceEmail);
        mvc.perform(post(ACCOUNTS + "/" + aliceId + "/platform-role")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.platform_role").value("operator"));

        // 4. 新运营账号经运营入口登录可管
        String aliceToken = adminLoginOk(aliceEmail, ItAccounts.IT_PASSWORD);
        mvc.perform(get(ACCOUNTS).header("Authorization", ItAccounts.bearer(aliceToken)))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/audit-events").header("Authorization", ItAccounts.bearer(aliceToken)))
                .andExpect(status().isOk());

        // 5. 回收其角色：管理端访问即时 403，运营入口登录亦拒；平台仍留一名在任运营
        mvc.perform(delete(ACCOUNTS + "/" + aliceId + "/platform-role")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.platform_role").value("none"));
        mvc.perform(get(ACCOUNTS).header("Authorization", ItAccounts.bearer(aliceToken)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        adminLogin(aliceEmail, ItAccounts.IT_PASSWORD)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        assertThat(
                        jdbc.queryForList(
                                "SELECT id FROM business_account WHERE platform_role = 'operator'"
                                        + " AND status = 'active'",
                                String.class))
                .containsExactly(SEED_ACCOUNT_ID);

        // 审计链（操作人/对象/前后值齐备，§7.10）
        assertThat(
                        jdbc.queryForList(
                                "SELECT action FROM system_audit_event WHERE action LIKE 'operator.%'"
                                        + " ORDER BY occurred_at, id",
                                String.class))
                .containsExactly("operator.bootstrap", "operator.password_change", "operator.role.granted", "operator.role.revoked");
        List<String> roleAudits =
                jdbc.queryForList(
                        "SELECT CONCAT(actor_id, '>', subject_id) FROM system_audit_event"
                                + " WHERE action IN ('operator.role.granted', 'operator.role.revoked')",
                        String.class);
        assertThat(roleAudits).containsOnly(SEED_ACCOUNT_ID + ">" + aliceId);
    }

    // ===== 内部装配 =====

    /** 运营入口登录（POST /api/v1/admin/auth/login；console /ops/login 的后端落点）。 */
    private ResultActions adminLogin(String email, String password) throws Exception {
        return mvc.perform(post("/api/v1/admin/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + email + "\",\"password\":\"" + password + "\"}"));
    }

    private String adminLoginOk(String email, String password) throws Exception {
        MvcResult result = adminLogin(email, password).andExpect(status().isOk()).andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("access_token").asString();
    }

    private String accountIdOf(String email) {
        return jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
    }
}
