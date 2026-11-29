package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import com.uwork.server.platform.mail.manager.DevLogMailSender;

/**
 * 登录配置管理面（US-PLT-11 后端）：九项写入后公开面生效（≤60s 缓存轮询＋ETag 变化）、
 * 常量项置关 400＋denied 审计、影响预览计数、强制下线 policy_version+1、每次写审计含操作人与前后值。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AuthConfigAdminIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account_identity");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM system_auth_config");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "authcfg-op@example.com");
    }

    @Test
    void nineItemUpdateTakesEffectOnPublicEndpointWithinSixtySeconds() throws Exception {
        String etagBefore = mvc.perform(get("/api/v1/public/auth-config"))
                .andReturn().getResponse().getHeader("ETag");
        mvc.perform(put("/api/v1/admin/auth-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(fullBody("false", "true", "off", "[\"example.com\"]", "true")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.login_methods.wechat").value(false))
                .andExpect(jsonPath("$.registration.email_domain_allowlist[0]").value("example.com"))
                .andExpect(jsonPath("$.updated_by").isString());
        // 公开面 ≤60s 轮询（缓存过期后反映新值＋ETag 变化）
        long deadline = System.currentTimeMillis() + 65_000;
        boolean reflected = false;
        String etagAfter = etagBefore;
        while (System.currentTimeMillis() < deadline && !reflected) {
            var result = mvc.perform(get("/api/v1/public/auth-config")).andReturn();
            etagAfter = result.getResponse().getHeader("ETag");
            reflected = result.getResponse().getContentAsString().contains("example.com");
            if (!reflected) {
                Thread.sleep(2000);
            }
        }
        assertThat(reflected).as("公开配置 ≤60s 生效").isTrue();
        assertThat(etagAfter).isNotEqualTo(etagBefore);
        // 写审计含操作人与前后值
        String metadata = jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event WHERE action = 'admin.auth-config.updated'",
                String.class);
        assertThat(metadata).contains("\"before\"").contains("\"after\"");
        String actorId = jdbc.queryForObject(
                "SELECT actor_id FROM system_audit_event WHERE action = 'admin.auth-config.updated'",
                String.class);
        String expectedOperator = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'authcfg-op@example.com'",
                String.class);
        assertThat(actorId).isEqualTo(expectedOperator);
    }

    @Test
    void constantItemsCannotBeTurnedOff() throws Exception {
        // 邮箱注册置关 → 400 AUTH_CONSTANT_REQUIRED（红验）＋denied 审计
        mvc.perform(put("/api/v1/admin/auth-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(fullBody("true", "true", "off", "[]", "true")
                                .replace("\"registration\":{\"email\":true", "\"registration\":{\"email\":false")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("AUTH_CONSTANT_REQUIRED"));
        // 邮箱密码登录置关同样拒绝
        mvc.perform(put("/api/v1/admin/auth-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(fullBody("true", "true", "off", "[]", "true")
                                .replace("\"email_password\":true", "\"email_password\":false")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("AUTH_CONSTANT_REQUIRED"));
        Integer denied = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.auth-config.denied'",
                Integer.class);
        assertThat(denied).isEqualTo(2);
    }

    @Test
    void impactPreviewCountsWechatOnlyNoPasswordAccounts() throws Exception {
        // 直插：1 个 wechat-only 无密码账号＋1 个 wechat+密码账号
        jdbc.update("INSERT INTO business_account (id, primary_email, email_verified_at, display_name,"
                + " password_hash, status) VALUES ('acc0000000w', 'w1@example.com', NOW(6), 'w1', NULL,"
                + " 'active'), ('acc0000000x', 'w2@example.com', NOW(6), 'w2', 'hash-x', 'active')");
        jdbc.update("INSERT INTO business_account_identity (id, account_id, provider, external_id,"
                + " verified_at, metadata) VALUES ('idn0000001', 'acc0000000w', 'wechat', 'wx-1',"
                + " NOW(6), '{}'), ('idn0000002', 'acc0000000x', 'wechat', 'wx-2', NOW(6), '{}')");
        mvc.perform(MockMvcRequestBuilders.post("/api/v1/admin/auth-config/impact-preview")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(fullBody("false", "true", "off", "[]", "true")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.wechat_login_disabled.accounts").value(1))
                .andExpect(jsonPath("$.wechat_login_disabled.description")
                        .value("仅用微信登录且未设密码的账号（登录页引导「通过已验证邮箱设置密码」）"));
    }

    @Test
    void forceLogoutBumpsPolicyVersionAndAudit() throws Exception {
        String userToken = ItAccounts.registerAndLogin(mvc, mailBox, "authcfg-user@example.com");
        String accountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'authcfg-user@example.com'",
                String.class);
        // 受影响存量：给该账号直插微信身份（仅用微信登录且未设密码的口径命中者）
        jdbc.update("INSERT INTO business_account_identity (id, account_id, provider, external_id,"
                + " verified_at, metadata) VALUES ('idn0000009', ?, 'wechat', 'wx-9', NOW(6), '{}')",
                accountId);
        // ① 默认不强制：会话保留（令牌仍有效——非 operator 访问管理面为 403 而非 401）
        mvc.perform(put("/api/v1/admin/auth-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(fullBody("false", "true", "off", "[]", "true")))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/audit-events").header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isForbidden());
        // ② 勾选强制下线：受影响账号 policy_version+1 → 旧 access 下次请求 401（P-10）
        mvc.perform(put("/api/v1/admin/auth-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(fullBody("false", "true", "off", "[]", "true")
                                .replaceFirst("\\}$", ",\"force_logout_affected\":true}")))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/audit-events").header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isUnauthorized());
        Integer forceAudit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.auth-config.force-logout'",
                Integer.class);
        assertThat(forceAudit).isEqualTo(1);
    }

    private static String fullBody(
            String wechat, String openRegistration, String humanVerification,
            String allowlist, String phonePassword) {
        return "{\"login_methods\":{\"email_password\":true,\"phone_password\":" + phonePassword
                + ",\"wechat\":" + wechat + "},\"registration\":{\"email\":true,\"open_registration\":"
                + openRegistration + ",\"email_domain_allowlist\":" + allowlist
                + ",\"human_verification\":\"" + humanVerification + "\"},\"login_page\":"
                + "{\"default_method\":\"email_password\",\"method_order\":[\"email_password\"]}}";
    }
}
