package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 密码登录、锁定与 refresh 轮换（US-CLI-02 验收 6 条；软件设计 §7.5）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class LoginIT extends ItBase {

    private static final String EMAIL = "login-user@example.com";
    private static final String PASSWORD = "sun-lamp-harbor";
    private static final Pattern CODE_PATTERN = Pattern.compile("\\b(\\d{6})\\b");

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void resetConfig() {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
    }

    @Test
    void correctCredentialsIssueSession() throws Exception {
        registerAccount();
        mvc.perform(post("/api/v1/auth/login/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.account_id").isString())
                .andExpect(jsonPath("$.access_token").isString())
                .andExpect(jsonPath("$.refresh_token").isString())
                .andExpect(jsonPath("$.expires_in").value(900));
    }

    @Test
    void failureCopyIsIdenticalForUnknownAccountAndWrongPassword() throws Exception {
        registerAccount();
        String unknownBody = loginBody("nobody@example.com", PASSWORD);
        String wrongPasswordBody = loginBody(EMAIL, "wrong-pass-phrase");
        String unknownDetail = extractJsonField(unknownBody, "detail");
        String wrongDetail = extractJsonField(wrongPasswordBody, "detail");
        assertThat(unknownDetail).isEqualTo(wrongDetail);
    }

    @Test
    void fiveConsecutiveFailuresLockAccountForFifteenMinutes() throws Exception {
        registerAccount();
        for (int i = 0; i < 4; i++) {
            mvc.perform(post("/api/v1/auth/login/email")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"email\":\"" + EMAIL + "\",\"password\":\"bad-pass-" + i + "\"}"))
                    .andExpect(status().isUnauthorized());
        }
        mvc.perform(post("/api/v1/auth/login/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\",\"password\":\"bad-pass-5\"}"))
                .andExpect(status().isLocked())
                .andExpect(jsonPath("$.code").value("AUTH_LOCKED"));
        Boolean locked = jdbc.queryForObject(
                "SELECT status = 'locked' FROM business_account WHERE primary_email = ?",
                Boolean.class,
                EMAIL);
        assertThat(locked).isTrue();
        Integer lockAudit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'auth.locked'", Integer.class);
        assertThat(lockAudit).isEqualTo(1);
        mvc.perform(post("/api/v1/auth/login/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isLocked())
                .andExpect(jsonPath("$.code").value("AUTH_LOCKED"));
    }

    @Test
    void emailPasswordLoginStaysOnEvenWhenRowSaysOff() throws Exception {
        registerAccount();
        jdbc.update(
                "INSERT INTO system_auth_config (version, login_methods, registration,"
                        + " login_page, updated_by) VALUES (1, ?, '{}', '{}', 'it')",
                "{\"email_password\":false,\"phone_password\":true,\"wechat\":true}");
        mvc.perform(post("/api/v1/auth/login/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isOk());
    }

    @Test
    void ipIsRateLimitedAtTwentyAttemptsPerHour() throws Exception {
        registerAccount();
        // F39：限流键=真实 remoteAddr（127.0.0.1）；伪造 X-Forwarded-For 不得改变限流键
        for (int i = 0; i < 20; i++) {
            jdbc.update(
                    "INSERT INTO system_audit_event (id, actor_type, actor_id, action, outcome,"
                            + " metadata) VALUES (?, 'account', ?, 'auth.login', 'denied',"
                            + " JSON_OBJECT('ip', '127.0.0.1'))",
                    "evt" + String.format("%09d", i), "victim" + i);
        }
        mvc.perform(post("/api/v1/auth/login/email")
                        .header("X-Forwarded-For", "203.0.113.9")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("AUTH_LOCKED"));
    }

    @Test
    void passwordlessAccountGetsGuidanceMarker() throws Exception {
        jdbc.update(
                "INSERT INTO business_account (id, primary_email, email_verified_at,"
                        + " display_name, status) VALUES (?, 'no-pass@example.com', NOW(6),"
                        + " 'nopass', 'active')",
                "npa000000001");
        mvc.perform(post("/api/v1/auth/login/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"no-pass@example.com\",\"password\":\"whatever-123\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"))
                .andExpect(jsonPath("$.set_password_guidance").value(true));
    }

    // T02（F01/F02）：稳定会话与轮换历史分离；正常刷新不换会话行；复用撤销稳定会话
    @Test
    void refreshKeepsStableSessionAndReuseRevokesIt() throws Exception {
        registerAccount();
        String firstRefresh = extractJsonField(
                loginBody(EMAIL, PASSWORD), "refresh_token");
        Integer sessionsBefore = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_auth_session", Integer.class);
        Integer aliveBefore = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_auth_session WHERE revoked_at IS NULL",
                Integer.class);
        MvcResult rotated =
                mvc.perform(post("/api/v1/auth/refresh")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"refresh_token\":\"" + firstRefresh + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        String secondRefresh =
                extractJsonField(rotated.getResponse().getContentAsString(), "refresh_token");
        assertThat(secondRefresh).isNotEqualTo(firstRefresh);
        // 稳定会话：轮换不新增会话行、不撤销（在途轮仍有效）
        Integer sessionRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_auth_session", Integer.class);
        assertThat(sessionRows).isEqualTo(sessionsBefore);
        Integer aliveSessions = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_auth_session WHERE revoked_at IS NULL",
                Integer.class);
        assertThat(aliveSessions).isEqualTo(aliveBefore);
        // 轮换历史：本次登录会话新增一行成链，旧行已消费
        Integer consumedOld = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_auth_refresh_token WHERE consumed_at IS NOT NULL",
                Integer.class);
        assertThat(consumedOld).isEqualTo(1);
        Integer chained = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_auth_refresh_token child"
                        + " JOIN business_auth_refresh_token parent"
                        + " ON child.parent_id = parent.id WHERE parent.consumed_at IS NOT NULL",
                Integer.class);
        assertThat(chained).isEqualTo(1);
        // 复用已消费旧 refresh → 401，稳定会话撤销已持久化（不随异常回滚）
        mvc.perform(post("/api/v1/auth/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refresh_token\":\"" + firstRefresh + "\"}"))
                .andExpect(status().isUnauthorized());
        Integer revokedSessions = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_auth_session WHERE revoked_at IS NOT NULL",
                Integer.class);
        assertThat(revokedSessions).isEqualTo(1);
    }

    private void registerAccount() throws Exception {
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\"}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/auth/register/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"email\":\"" + EMAIL + "\",\"code\":\""
                                        + mailCode()
                                        + "\",\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isOk());
    }

    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    private String mailCode() {
        String body = mailBox.lastBody();
        Matcher m = CODE_PATTERN.matcher(body);
        assertThat(m.find()).isTrue();
        return m.group(1);
    }

    private String loginBody(String email, String password) throws Exception {
        MvcResult result =
                mvc.perform(post("/api/v1/auth/login/email")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"email\":\"" + email + "\",\"password\":\"" + password + "\"}"))
                        .andReturn();
        return result.getResponse().getContentAsString();
    }

    private static String extractJsonField(String body, String field) {
        Matcher m = Pattern.compile("\"" + field + "\":\"([^\"]*)\"").matcher(body);
        assertThat(m.find()).isTrue();
        return m.group(1);
    }
}
