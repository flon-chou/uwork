package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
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
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 找回密码（US-CLI-03 验收 3 条；软件设计 §7.6）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PasswordResetIT extends ItBase {

    private static final String EMAIL = "reset-user@example.com";
    private static final String OLD_PASSWORD = "sun-lamp-harbor";
    private static final String NEW_PASSWORD = "moon-river-north";
    private static final Pattern TOKEN_PATTERN =
            Pattern.compile("令牌重置密码（30 分钟内有效）：\\n([A-Za-z0-9_-]{20,})");

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    @BeforeEach
    void resetConfigAndMail() {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        mailBox.clear();
    }

    @Test
    void resetReplyIsIdenticalForKnownAndUnknownEmail() throws Exception {
        registerAccount();
        MvcResult known =
                mvc.perform(post("/api/v1/auth/password/reset")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"email\":\"" + EMAIL + "\"}"))
                        .andExpect(status().isAccepted())
                        .andReturn();
        MvcResult unknown =
                mvc.perform(post("/api/v1/auth/password/reset")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"email\":\"nobody@example.com\"}"))
                        .andExpect(status().isAccepted())
                        .andReturn();
        assertThat(known.getResponse().getContentAsString())
                .isEqualTo(unknown.getResponse().getContentAsString());
    }

    @Test
    void invalidOrConsumedTokenIsRejected() throws Exception {
        registerAccount();
        mvc.perform(post("/api/v1/auth/password/reset")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\"}"))
                .andExpect(status().isAccepted());
        String token = resetTokenFromMail();
        mvc.perform(post("/api/v1/auth/password/reset/confirm")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"token\":\"" + token + "\",\"new_password\":\"" + NEW_PASSWORD
                                        + "\"}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/auth/password/reset/confirm")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"token\":\"" + token + "\",\"new_password\":\"" + NEW_PASSWORD
                                        + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("AUTH_RESET_TOKEN_INVALID"));
        mvc.perform(post("/api/v1/auth/password/reset/confirm")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"token\":\"bogus-token-value\",\"new_password\":\"x\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("AUTH_RESET_TOKEN_INVALID"));
    }

    @Test
    void resetUpdatesPasswordInvalidatesOldRefreshAndWritesAudit() throws Exception {
        registerAccount();
        String oldRefresh = loginAndReturnRefresh(OLD_PASSWORD);
        mvc.perform(post("/api/v1/auth/password/reset")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\"}"))
                .andExpect(status().isAccepted());
        String token = resetTokenFromMail();
        mvc.perform(post("/api/v1/auth/password/reset/confirm")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"token\":\"" + token + "\",\"new_password\":\"" + NEW_PASSWORD
                                        + "\"}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/auth/login/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + NEW_PASSWORD + "\"}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/auth/login/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + OLD_PASSWORD + "\"}"))
                .andExpect(status().isUnauthorized());
        mvc.perform(post("/api/v1/auth/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refresh_token\":\"" + oldRefresh + "\"}"))
                .andExpect(status().isUnauthorized());
        Integer auditRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'auth.password_reset'",
                Integer.class);
        assertThat(auditRows).isEqualTo(1);
    }

    private void registerAccount() throws Exception {
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\"}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/auth/register/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"email\":\"" + EMAIL + "\",\"code\":\"" + mailCode()
                                        + "\",\"password\":\"" + OLD_PASSWORD + "\"}"))
                .andExpect(status().isOk());
        mailBox.clear();
    }

    private String mailCode() {
        Matcher m =
                Pattern.compile("\\b(\\d{6})\\b").matcher(mailBox.lastBody());
        assertThat(m.find()).isTrue();
        return m.group(1);
    }

    private String resetTokenFromMail() {
        Matcher m = TOKEN_PATTERN.matcher(mailBox.lastBody());
        assertThat(m.find()).as("重置邮件应含一次性令牌").isTrue();
        return m.group(1);
    }

    private String loginAndReturnRefresh(String password) throws Exception {
        MvcResult result =
                mvc.perform(post("/api/v1/auth/login/email")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + password + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        return extract(result.getResponse().getContentAsString(), "refresh_token");
    }

    private static String extract(String body, String field) {
        Matcher m = Pattern.compile("\"" + field + "\":\"([^\"]*)\"").matcher(body);
        assertThat(m.find()).isTrue();
        return m.group(1);
    }
}
