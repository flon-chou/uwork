package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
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

/** 邮箱注册（US-CLI-01 验收 7 条＋分场景 5 条；软件设计 §7.3.1/§7.5）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class RegistrationIT extends ItBase {

    private static final Pattern CODE_PATTERN = Pattern.compile("\\b(\\d{6})\\b");

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @Autowired DevLogMailSender mailBox;

    @BeforeEach
    void resetConfigAndMailBox() {
        jdbc.update("DELETE FROM system_auth_config");
        mailBox.clear();
    }

    @Test
    void requestCodeSendsSixDigitCode() throws Exception {
        String code = requestCode("user-register-a@example.com");
        assertThat(code).hasSize(6).containsOnlyDigits();
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_registration_ticket WHERE channel='email_code'",
                Integer.class);
        assertThat(count).isEqualTo(1);
    }

    @Test
    void requestCodeIsRateLimitedWithinSixtySeconds() throws Exception {
        requestCode("user-register-b@example.com");
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user-register-b@example.com\"}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("VERIFICATION_CODE_RATE_LIMITED"));
    }

    @Test
    void requestCodeIsCappedAtTenPerDay() throws Exception {
        String email = "user-register-c@example.com";
        String target = email.toLowerCase();
        for (int i = 0; i < 10; i++) {
            jdbc.update(
                    "INSERT INTO business_registration_ticket (id, token_hash, channel, target,"
                            + " payload, expires_at) VALUES (?, SHA2(? ,256), 'email_code', ?, '{}',"
                            + " DATE_ADD(NOW(6), INTERVAL 30 MINUTE))",
                    "tck" + "c" + String.format("%07d", i), "seed" + i, target);
        }
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + email + "\"}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("VERIFICATION_CODE_RATE_LIMITED"));
    }

    @Test
    void codeAloneCreatesNoAccountAndNoTokens() throws Exception {
        requestCode("user-register-d@example.com");
        Integer accounts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_account WHERE primary_email=?",
                Integer.class,
                "user-register-d@example.com");
        assertThat(accounts).isZero();
        Integer sessions =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_auth_session s"
                                + " JOIN business_account a ON a.id = s.account_id"
                                + " WHERE a.primary_email = ?",
                        Integer.class,
                        "user-register-d@example.com");
        assertThat(sessions).isZero();
    }

    @Test
    void normalizedDuplicateEmailIsTaken() throws Exception {
        register("user-register-e@example.com", "sun-lamp-harbor");
        mvc.perform(post("/api/v1/auth/register/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"email\":\" User-Register-E@Example.COM \",\"code\":\"000000\","
                                        + "\"password\":\"sun-lamp-harbor\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACCOUNT_EMAIL_TAKEN"));
    }

    @Test
    void weakPasswordIsRejected() throws Exception {
        String code = requestCode("user-register-f@example.com");
        mvc.perform(post("/api/v1/auth/register/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"email\":\"user-register-f@example.com\",\"code\":\"" + code
                                        + "\",\"password\":\"12345678901\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("WEAK_PASSWORD"));
    }

    @Test
    void closedRegistrationIsRejectedEvenWhenCalledDirectly() throws Exception {
        jdbc.update(
                "INSERT INTO system_auth_config (version, login_methods, registration,"
                        + " login_page, updated_by) VALUES (1, '{}', ?, '{}', 'it')",
                "{\"email\":true,\"open_registration\":false,"
                        + "\"email_domain_allowlist\":[],\"human_verification\":\"off\"}");
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user-register-g@example.com\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("REGISTRATION_CLOSED"));
        mvc.perform(post("/api/v1/auth/register/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"email\":\"user-register-g@example.com\",\"code\":\"123456\","
                                        + "\"password\":\"sun-lamp-harbor\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("REGISTRATION_CLOSED"));
    }

    @Test
    void allowlistBlocksOutsideDomains() throws Exception {
        jdbc.update(
                "INSERT INTO system_auth_config (version, login_methods, registration,"
                        + " login_page, updated_by) VALUES (1, '{}', ?, '{}', 'it')",
                "{\"email\":true,\"open_registration\":true,"
                        + "\"email_domain_allowlist\":[\"corp.example\"],"
                        + "\"human_verification\":\"off\"}");
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"outsider@other.example\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("REGISTRATION_DOMAIN_BLOCKED"));
        String code = requestCode("member@corp.example");
        mvc.perform(post("/api/v1/auth/register/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"email\":\"member@corp.example\",\"code\":\"" + code
                                        + "\",\"password\":\"sun-lamp-harbor\"}"))
                .andExpect(status().isOk());
    }

    // T02 红验（F03）：错误验证码的失败计数必须跨被拒的注册请求真实持久化
    @Test
    void wrongCodeAttemptsSurviveRejectedRegistration() throws Exception {
        String email = "wrong-attempts@audit.invalid";
        requestCode(email);
        for (int i = 0; i < 5; i++) {
            mvc.perform(post("/api/v1/auth/register/email")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"email\":\"" + email
                                    + "\",\"code\":\"not-a-code\",\"password\":\"audit-pass-phrase\"}"))
                    .andExpect(status().isBadRequest());
        }
        Integer attempts = jdbc.queryForObject(
                "SELECT attempt_count FROM business_registration_ticket WHERE target = ?",
                Integer.class, email);
        assertThat(attempts).isEqualTo(5);
    }

    @Test
    void fullRegistrationCreatesVerifiedAccountSessionAndAudit() throws Exception {
        String code = requestCode("user-register-h@example.com");
        MvcResultResult result = registerForResult("user-register-h@example.com", code);
        Integer accountCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_account WHERE primary_email=?",
                Integer.class,
                "user-register-h@example.com");
        assertThat(accountCount).isEqualTo(1);
        Integer verified = jdbc.queryForObject(
                "SELECT email_verified_at IS NOT NULL FROM business_account WHERE primary_email=?",
                Integer.class,
                "user-register-h@example.com");
        assertThat(verified).isEqualTo(1);
        Integer consumed = jdbc.queryForObject(
                "SELECT consumed_at IS NOT NULL FROM business_registration_ticket"
                        + " WHERE channel='email_code' AND target=?",
                Integer.class,
                "user-register-h@example.com");
        assertThat(consumed).isEqualTo(1);
        Integer auditRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action='account.registered'"
                        + " AND actor_id=?",
                Integer.class,
                result.accountId);
        assertThat(auditRows).isEqualTo(1);
    }

    private String requestCode(String email) throws Exception {
        mailBox.clear();
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + email + "\"}"))
                .andExpect(status().isOk());
        String body = mailBox.lastBody();
        Matcher m = CODE_PATTERN.matcher(body);
        assertThat(m.find()).as("邮件正文应含 6 位验证码").isTrue();
        return m.group(1);
    }

    private void register(String email, String password) throws Exception {
        String code = requestCode(email);
        registerForResult(email, code, password);
    }

    private MvcResultResult registerForResult(String email, String code) throws Exception {
        return registerForResult(email, code, "sun-lamp-harbor");
    }

    private MvcResultResult registerForResult(String email, String code, String password)
            throws Exception {
        MvcResult mvResult =
                mvc.perform(post("/api/v1/auth/register/email")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        "{\"email\":\"" + email + "\",\"code\":\"" + code
                                                + "\",\"password\":\"" + password + "\"}"))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.account_id").isString())
                        .andExpect(jsonPath("$.access_token").isString())
                        .andExpect(jsonPath("$.refresh_token").isString())
                        .andExpect(jsonPath("$.expires_in").value(900))
                        .andReturn();
        String body = mvResult.getResponse().getContentAsString();
        Matcher accountId = Pattern.compile("\"account_id\":\"([a-z2-7]{12})\"").matcher(body);
        assertThat(accountId.find()).isTrue();
        return new MvcResultResult(accountId.group(1));
    }

    private record MvcResultResult(String accountId) {}
}
