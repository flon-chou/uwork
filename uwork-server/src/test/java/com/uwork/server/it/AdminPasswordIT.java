package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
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
import org.springframework.test.web.servlet.ResultActions;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/**
 * 运营改密（US-PLT-18 后端半边；软件设计 §7.8/§7.10；运营端双入口计划 T4）：改密正负例；
 * 改密后旧密码登录拒、新密码可登；最小闭环——当前会话不强制失效（policy_version 不递增）。
 * 操作者＝管理端授权的第二名运营账号（不触碰首个运营账号种子的口令）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AdminPasswordIT extends ItBase {

    private static final String SEED_ACCOUNT_ID = "ops000000001";
    private static final String OPERATOR_EMAIL = "pw-op@example.com";
    private static final String NEW_PASSWORD = "moon-river-north-2";
    private static final String ADMIN_PROBE_PATH = "/api/v1/admin/audit-events";
    private static final String CHANGE_PATH = "/api/v1/admin/me/password";
    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @Autowired DevLogMailSender mailBox;

    String operatorToken;
    String operatorAccountId;

    @BeforeEach
    void resetState() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_account WHERE id <> ?", SEED_ACCOUNT_ID);
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update(
                "UPDATE business_account SET status = 'active', locked_until = NULL,"
                        + " platform_role = 'operator' WHERE id = ?",
                SEED_ACCOUNT_ID);
        mailBox.clear();
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, OPERATOR_EMAIL);
        operatorAccountId =
                jdbc.queryForObject(
                        "SELECT id FROM business_account WHERE primary_email = ?",
                        String.class,
                        OPERATOR_EMAIL);
    }

    @Test
    void changePasswordWithCorrectOldPasswordKeepsCurrentSessionAndRotatesCredential() throws Exception {
        int policyVersionBefore = policyVersion(operatorAccountId);
        change(ItAccounts.IT_PASSWORD, NEW_PASSWORD)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.password_changed").value(true));
        // 最小闭环：不递增 policy_version，当前会话照常可用
        assertThat(policyVersion(operatorAccountId)).isEqualTo(policyVersionBefore);
        mvc.perform(get(ADMIN_PROBE_PATH).header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        // 审计：操作人＝operator、对象＝本人账号，不含新旧密码
        List<Map<String, Object>> audits = audits("operator.password_change", "success");
        assertThat(audits).hasSize(1);
        assertThat(audits.get(0).get("actor_type")).isEqualTo("operator");
        assertThat(audits.get(0).get("actor_id")).isEqualTo(operatorAccountId);
        assertThat(audits.get(0).get("subject_id")).isEqualTo(operatorAccountId);
        String metadata = String.valueOf(audits.get(0).get("metadata"));
        assertThat(metadata).doesNotContain(NEW_PASSWORD).doesNotContain(ItAccounts.IT_PASSWORD);
        // 改密后：旧密码登录拒、新密码可登（公共入口与运营入口同一密码面）
        adminLogin(ItAccounts.IT_PASSWORD).andExpect(status().isUnauthorized());
        publicLogin(ItAccounts.IT_PASSWORD).andExpect(status().isUnauthorized());
        String freshToken = adminLoginOk(NEW_PASSWORD);
        mvc.perform(get(ADMIN_PROBE_PATH).header("Authorization", ItAccounts.bearer(freshToken)))
                .andExpect(status().isOk());
    }

    @Test
    void wrongOldPasswordIsUnauthorizedAndLeavesPasswordUnchanged() throws Exception {
        change("wrong-old-pass", NEW_PASSWORD)
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"));
        // 原密码仍可登录（哈希未被替换）；无成功审计，仅 denied 留痕（不记密码）
        adminLogin(ItAccounts.IT_PASSWORD).andExpect(status().isOk());
        assertThat(audits("operator.password_change", "success")).isEmpty();
        List<Map<String, Object>> denied = audits("operator.password_change", "denied");
        assertThat(denied).hasSize(1);
        assertThat(denied.get(0).get("actor_type")).isEqualTo("operator");
        assertThat(String.valueOf(denied.get(0).get("metadata")))
                .contains("bad_old_password")
                .doesNotContain("wrong-old-pass")
                .doesNotContain(NEW_PASSWORD);
    }

    @Test
    void weakNewPasswordIsRejectedByRegistrationStrengthRules() throws Exception {
        // 强度沿用注册口径（§7.5）：长度不足、纯字母
        for (String weak : List.of("short", "abcdefghijk")) {
            change(ItAccounts.IT_PASSWORD, weak)
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("WEAK_PASSWORD"));
        }
        adminLogin(ItAccounts.IT_PASSWORD).andExpect(status().isOk());
        assertThat(audits("operator.password_change", "success")).isEmpty();
    }

    @Test
    void requiresOperatorAdminSessionAndValidPayload() throws Exception {
        // 无凭证／无效令牌：401（拦截器）
        changeWithoutToken("any-old-pass-1", NEW_PASSWORD).andExpect(status().isUnauthorized());
        mvc.perform(put(CHANGE_PATH)
                        .header("Authorization", "Bearer not-a-jwt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"old_password\":\"x\",\"new_password\":\"y\"}"))
                .andExpect(status().isUnauthorized());
        // operator 的公共会话（user 域）：401（管理端只认运营入口会话）
        String publicToken = ItAccounts.loginEmail(mvc, OPERATOR_EMAIL);
        mvc.perform(put(CHANGE_PATH)
                        .header("Authorization", ItAccounts.bearer(publicToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"old_password\":\"" + ItAccounts.IT_PASSWORD + "\",\"new_password\":\""
                                + NEW_PASSWORD + "\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"));
        // 非 operator：403
        String userToken = ItAccounts.registerAndLogin(mvc, mailBox, "pw-user@example.com");
        mvc.perform(put(CHANGE_PATH)
                        .header("Authorization", ItAccounts.bearer(userToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"old_password\":\"x\",\"new_password\":\"y\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        // 载荷校验：缺字段 400（旧密码留空触发 @NotBlank）
        change("", NEW_PASSWORD).andExpect(status().isBadRequest());
        adminLogin(ItAccounts.IT_PASSWORD).andExpect(status().isOk());
    }

    // ===== 内部装配 =====

    /** 当前操作者发起改密（携 admin 域令牌）。 */
    private ResultActions change(String oldPassword, String newPassword) throws Exception {
        return mvc.perform(put(CHANGE_PATH)
                .header("Authorization", ItAccounts.bearer(operatorToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"old_password\":\"" + oldPassword + "\",\"new_password\":\"" + newPassword + "\"}"));
    }

    /** 不携凭证（无令牌用例）。 */
    private ResultActions changeWithoutToken(String oldPassword, String newPassword)
            throws Exception {
        return mvc.perform(put(CHANGE_PATH)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"old_password\":\"" + oldPassword + "\",\"new_password\":\"" + newPassword + "\"}"));
    }

    private ResultActions adminLogin(String password) throws Exception {
        return mvc.perform(post("/api/v1/admin/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + OPERATOR_EMAIL + "\",\"password\":\"" + password + "\"}"));
    }

    private String adminLoginOk(String password) throws Exception {
        return JSON.readTree(adminLogin(password)
                        .andExpect(status().isOk())
                        .andReturn()
                        .getResponse()
                        .getContentAsString())
                .path("access_token")
                .asString();
    }

    private ResultActions publicLogin(String password) throws Exception {
        return mvc.perform(post("/api/v1/auth/login/email")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + OPERATOR_EMAIL + "\",\"password\":\"" + password + "\"}"));
    }

    private int policyVersion(String accountId) {
        return jdbc.queryForObject(
                "SELECT policy_version FROM business_account WHERE id = ?", Integer.class, accountId);
    }

    private List<Map<String, Object>> audits(String action, String outcome) {
        return jdbc.queryForList(
                "SELECT actor_type, actor_id, subject_type, subject_id, outcome, metadata"
                        + " FROM system_audit_event WHERE action = ? AND outcome = ? ORDER BY occurred_at, id",
                action,
                outcome);
    }
}
