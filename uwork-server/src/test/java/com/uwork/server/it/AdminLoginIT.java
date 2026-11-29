package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import tools.jackson.databind.ObjectMapper;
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
import org.springframework.test.web.servlet.ResultActions;
import com.uwork.server.platform.mail.manager.DevLogMailSender;

/**
 * 运营登录端点与管理端会话域（US-PLT-01/US-PLT-18 后端半边；软件设计 §7.8/§7.10；运营端双入口计划 T2）：
 * 首个运营账号经运营入口登录签发 admin 会话域；非 operator 403；密码错走防枚举文案、跨入口合计锁定与
 * 按入口 IP 限流；**公共端点令牌打管理端 → 401**；刷新轮换后仍为 admin 域。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AdminLoginIT extends ItBase {

    /** 首个运营账号种子（V3；口令明文登记于软件设计 §7.10「部署与初始化」）。 */
    private static final String SEED_ACCOUNT_ID = "ops000000001";
    private static final String SEED_EMAIL = "super@uwork.io";
    private static final String SEED_PASSWORD = "UWork@2026";
    private static final ObjectMapper JSON = new ObjectMapper();

    /** 既有管理端只读端点（会话域校验的采样落点）。 */
    private static final String ADMIN_PROBE_PATH = "/api/v1/admin/audit-events";

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @Autowired DevLogMailSender mailBox;

    @BeforeEach
    void resetState() {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        // 首个运营账号种子保留并复位（其余账号与注册票据每例重建）
        jdbc.update("DELETE FROM business_account WHERE id <> ?", SEED_ACCOUNT_ID);
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update(
                "UPDATE business_account SET status = 'active', locked_until = NULL,"
                        + " platform_role = 'operator' WHERE id = ?",
                SEED_ACCOUNT_ID);
        mailBox.clear();
    }

    @Test
    void bootstrapOperatorLogsInViaAdminEndpointWithAdminChannel() throws Exception {
        MvcResult login =
                adminLogin(SEED_EMAIL, SEED_PASSWORD)
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.access_token").isString())
                        .andExpect(jsonPath("$.refresh_token").isString())
                        .andExpect(jsonPath("$.account_id").value(SEED_ACCOUNT_ID))
                        .andReturn();
        // 会话行记 admin 域（非公共登录的 user 域）
        assertThat(channelsOf(SEED_ACCOUNT_ID)).containsExactly("admin");
        // 审计对齐现行 auth.login 样式（auth.admin_login success，含入口 IP）
        List<java.util.Map<String, Object>> audits =
                jdbc.queryForList(
                        "SELECT actor_type, actor_id, outcome, metadata FROM system_audit_event"
                                + " WHERE action = 'auth.admin_login'");
        assertThat(audits).hasSize(1);
        assertThat(audits.get(0).get("actor_type")).isEqualTo("account");
        assertThat(audits.get(0).get("actor_id")).isEqualTo(SEED_ACCOUNT_ID);
        assertThat(audits.get(0).get("outcome")).isEqualTo("success");
        var metadata = JSON.readTree(String.valueOf(audits.get(0).get("metadata")));
        assertThat(metadata.path("method").asString()).isEqualTo("email_password");
        assertThat(metadata.path("ip").asString()).isEqualTo("127.0.0.1");
        // 种子会话可直接访问管理端
        String access = field(login.getResponse().getContentAsString(), "access_token");
        mvc.perform(get(ADMIN_PROBE_PATH).header("Authorization", ItAccounts.bearer(access)))
                .andExpect(status().isOk());
    }

    @Test
    void publicLoginKeepsUserChannelAndNonOperatorStaysForbidden() throws Exception {
        ItAccounts.registerAndLogin(mvc, mailBox, "login-user@example.com");
        assertThat(channelsOf(accountIdOf("login-user@example.com"))).containsExactly("user");
        String publicToken = ItAccounts.loginEmail(mvc, "login-user@example.com");
        // 非 operator 的既有 403 口径不变（角色校验先于会话域校验）
        mvc.perform(get(ADMIN_PROBE_PATH).header("Authorization", ItAccounts.bearer(publicToken)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
    }

    /**
     * 计划判据：公共端点令牌调管理端 → 401（operator 的公共会话亦然，管理端只认运营入口会话）。
     * 采样＝计划原文路径 /api/v1/admin/accounts（T3 实现）＋既有只读端点。
     */
    @Test
    void operatorPublicTokenIsRejectedByAdminApi() throws Exception {
        ItAccounts.registerOperator(mvc, mailBox, jdbc, "login-op@example.com");
        String operatorPublicToken = ItAccounts.loginEmail(mvc, "login-op@example.com");
        // 注册与公共登录各签发一条 user 域会话；运营播种签发一条 admin 域会话
        assertThat(channelsOf(accountIdOf("login-op@example.com")))
                .containsExactlyInAnyOrder("user", "admin", "user");
        int deniedBefore = adminAccessDeniedCount();
        for (String path : List.of("/api/v1/admin/accounts", ADMIN_PROBE_PATH)) {
            mvc.perform(get(path).header("Authorization", ItAccounts.bearer(operatorPublicToken)))
                    .andExpect(status().isUnauthorized())
                    .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"));
        }
        assertThat(adminAccessDeniedCount()).isEqualTo(deniedBefore + 2);
        // 同一账号经运营入口的会话照常可用
        String adminToken = ItAccounts.adminLogin(mvc, "login-op@example.com");
        mvc.perform(get(ADMIN_PROBE_PATH).header("Authorization", ItAccounts.bearer(adminToken)))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/accounts").header("Authorization", ItAccounts.bearer(adminToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items").isArray());
    }

    @Test
    void nonOperatorIsForbiddenOnAdminLogin() throws Exception {
        ItAccounts.registerAndLogin(mvc, mailBox, "login-user@example.com");
        String accountId = accountIdOf("login-user@example.com");
        int sessionsBefore = sessionCount(accountId);
        adminLogin("login-user@example.com", ItAccounts.IT_PASSWORD)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        // 不签发会话；留痕 reason=not_operator（计入运营入口 IP 限流）
        assertThat(sessionCount(accountId)).isEqualTo(sessionsBefore);
        Integer denied =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'auth.admin_login'"
                                + " AND actor_id = ? AND outcome = 'denied'"
                                + " AND metadata->>'$.reason' = 'not_operator'",
                        Integer.class,
                        accountId);
        assertThat(denied).isEqualTo(1);
    }

    @Test
    void wrongPasswordCopyMatchesPublicLoginAndLocksAcrossEntrances() throws Exception {
        String email = "login-lock@example.com";
        ItAccounts.registerOperator(mvc, mailBox, jdbc, email);
        String accountId = accountIdOf(email);
        // 防枚举：两入口密码错文案一致
        String adminDetail =
                detailOf(adminLogin(email, "wrong-pass-1")
                        .andExpect(status().isUnauthorized())
                        .andReturn());
        String publicDetail =
                detailOf(publicLogin(email, "wrong-pass-2")
                        .andExpect(status().isUnauthorized())
                        .andReturn());
        assertThat(adminDetail).isEqualTo(publicDetail).isEqualTo("邮箱或密码错误");
        // 跨入口合计锁定：公共入口再错 3 次（累计 4）→ 运营入口第 5 次失败即锁定
        for (int i = 3; i <= 4; i++) {
            publicLogin(email, "wrong-pass-" + i).andExpect(status().isUnauthorized());
        }
        adminLogin(email, "wrong-pass-5")
                .andExpect(status().isLocked())
                .andExpect(jsonPath("$.code").value("AUTH_LOCKED"));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT status FROM business_account WHERE id = ?", String.class, accountId))
                .isEqualTo("locked");
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'auth.locked'"
                                        + " AND actor_id = ?",
                                Integer.class,
                                accountId))
                .isEqualTo(1);
        // 锁定后正确口令亦拒，直至锁定期结束
        adminLogin(email, ItAccounts.IT_PASSWORD)
                .andExpect(status().isLocked())
                .andExpect(jsonPath("$.code").value("AUTH_LOCKED"));
    }

    /** IP 限流按入口分别计：运营入口满 20 次/小时不影响公共入口（反之亦然）。 */
    @Test
    void ipLimitCountsPerEntrance() throws Exception {
        String email = "login-ip@example.com";
        ItAccounts.registerAndLogin(mvc, mailBox, email);
        for (int i = 0; i < 20; i++) {
            jdbc.update(
                    "INSERT INTO system_audit_event (id, actor_type, actor_id, action, outcome,"
                            + " metadata) VALUES (?, 'account', ?, 'auth.admin_login', 'denied',"
                            + " JSON_OBJECT('ip', '127.0.0.1'))",
                    "evt" + String.format("%09d", i),
                    "victim" + i);
        }
        adminLogin(email, ItAccounts.IT_PASSWORD)
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("AUTH_LOCKED"));
        // 公共入口计数独立：同一 IP、同一时刻照常可登
        publicLogin(email, ItAccounts.IT_PASSWORD).andExpect(status().isOk());
    }

    /** 刷新轮换沿稳定会话行续签：会话行数不变、域仍 admin，新 access 仍可访问管理端。 */
    @Test
    void refreshKeepsAdminChannel() throws Exception {
        MvcResult login = adminLogin(SEED_EMAIL, SEED_PASSWORD).andExpect(status().isOk()).andReturn();
        int sessionRowsBefore = sessionCount(SEED_ACCOUNT_ID);
        MvcResult rotated =
                mvc.perform(post("/api/v1/auth/refresh")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"refresh_token\":\"" + field(login.getResponse().getContentAsString(), "refresh_token") + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(sessionCount(SEED_ACCOUNT_ID)).isEqualTo(sessionRowsBefore);
        assertThat(channelsOf(SEED_ACCOUNT_ID)).containsExactly("admin");
        mvc.perform(get(ADMIN_PROBE_PATH)
                        .header("Authorization", ItAccounts.bearer(field(rotated.getResponse().getContentAsString(), "access_token"))))
                .andExpect(status().isOk());
    }

    @Test
    void unknownAccountAndBlankFieldsAreRejectedWithoutLeaking() throws Exception {
        // 不存在的账号：与密码错同一文案（防枚举）
        String unknownDetail =
                detailOf(adminLogin("nobody@example.com", "whatever-pass")
                        .andExpect(status().isUnauthorized())
                        .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"))
                        .andReturn());
        assertThat(unknownDetail).isEqualTo("邮箱或密码错误");
        // 载荷校验：缺字段 400，不触发任何账号查询
        mvc.perform(post("/api/v1/admin/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + SEED_EMAIL + "\"}"))
                .andExpect(status().isBadRequest());
    }

    // ===== 内部装配 =====

    private ResultActions adminLogin(String email, String password) throws Exception {
        return mvc.perform(post("/api/v1/admin/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + email + "\",\"password\":\"" + password + "\"}"));
    }

    private ResultActions publicLogin(String email, String password) throws Exception {
        return mvc.perform(post("/api/v1/auth/login/email")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + email + "\",\"password\":\"" + password + "\"}"));
    }

    private List<String> channelsOf(String accountId) {
        return jdbc.queryForList(
                "SELECT channel FROM business_auth_session WHERE account_id = ? ORDER BY created_at, id",
                String.class,
                accountId);
    }

    private int sessionCount(String accountId) {
        return jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_auth_session WHERE account_id = ?", Integer.class, accountId);
    }

    private int adminAccessDeniedCount() {
        return jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.access.denied'"
                        + " AND outcome = 'denied'",
                Integer.class);
    }

    private String accountIdOf(String email) {
        return jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
    }

    private static String detailOf(MvcResult result) throws Exception {
        return JSON.readTree(result.getResponse().getContentAsString()).path("detail").asString();
    }

    private static String field(String body, String name) {
        java.util.regex.Matcher m =
                java.util.regex.Pattern.compile("\"" + name + "\":\"([^\"]+)\"").matcher(body);
        assertThat(m.find()).isTrue();
        return m.group(1);
    }
}
