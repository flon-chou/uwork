package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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

/** L1 前半全链路（server 侧）：发码→注册→登录→refresh 轮换→重置→旧会话失效，全程审计。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class L1FirstHalfIT extends ItBase {

    private static final String EMAIL = "l1-flow@example.com";
    private static final String PASSWORD = "sun-lamp-harbor";
    private static final String NEW_PASSWORD = "moon-river-north";

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    @BeforeEach
    void resetState() {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        mailBox.clear();
    }

    @Test
    void fullL1FirstHalfFlowWithAuditTrail() throws Exception {
        // 1. 发码
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\"}"))
                .andExpect(status().isOk());
        String code = mailCode();
        // 2. 注册（签发会话 #1）
        MvcResult registered =
                mvc.perform(post("/api/v1/auth/register/email")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        "{\"email\":\"" + EMAIL + "\",\"code\":\"" + code
                                                + "\",\"password\":\"" + PASSWORD + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        String accountBody = registered.getResponse().getContentAsString();
        String accountId = extract(accountBody, "account_id");
        String refresh1 = extract(accountBody, "refresh_token");
        assertThat(accountId).matches("[a-z2-7]{12}");
        // 3. 登录（签发会话 #2）
        MvcResult login =
                mvc.perform(post("/api/v1/auth/login/email")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + PASSWORD + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        String refresh2 = extract(login.getResponse().getContentAsString(), "refresh_token");
        // 4. refresh 轮换（轮换 refresh2）
        MvcResult rotated =
                mvc.perform(post("/api/v1/auth/refresh")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"refresh_token\":\"" + refresh2 + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        String refresh3 = extract(rotated.getResponse().getContentAsString(), "refresh_token");
        assertThat(refresh3).isNotEqualTo(refresh2);
        // 5. 重置密码（旧全部会话失效）
        mvc.perform(post("/api/v1/auth/password/reset")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\"}"))
                .andExpect(status().isAccepted());
        String resetToken = resetTokenFromMail();
        mvc.perform(post("/api/v1/auth/password/reset/confirm")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"token\":\"" + resetToken + "\",\"new_password\":\"" + NEW_PASSWORD
                                        + "\"}"))
                .andExpect(status().isOk());
        // 6. 旧 refresh 全失效（复用检测同置失效）
        mvc.perform(post("/api/v1/auth/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refresh_token\":\"" + refresh1 + "\"}"))
                .andExpect(status().isUnauthorized());
        mvc.perform(post("/api/v1/auth/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refresh_token\":\"" + refresh3 + "\"}"))
                .andExpect(status().isUnauthorized());
        // 7. 新密码可登录
        mvc.perform(post("/api/v1/auth/login/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + NEW_PASSWORD + "\"}"))
                .andExpect(status().isOk());
        // 8. 全程审计行
        assertThat(auditCount("account.registered", accountId)).isEqualTo(1);
        assertThat(auditCount("auth.login", accountId)).isEqualTo(2);
        assertThat(auditCount("auth.password_reset_requested", accountId)).isEqualTo(1);
        assertThat(auditCount("auth.password_reset", accountId)).isEqualTo(1);
    }

    private int auditCount(String action, String actorId) {
        Integer n =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = ? AND actor_id = ?"
                                + " AND outcome = 'success'",
                        Integer.class,
                        action,
                        actorId);
        return n == null ? 0 : n;
    }

    private String mailCode() {
        Matcher m = Pattern.compile("\\b(\\d{6})\\b").matcher(mailBox.lastBody());
        assertThat(m.find()).isTrue();
        return m.group(1);
    }

    private String resetTokenFromMail() {
        Matcher m =
                Pattern.compile("令牌重置密码（30 分钟内有效）：\\n([A-Za-z0-9_-]{20,})")
                        .matcher(mailBox.lastBody());
        assertThat(m.find()).isTrue();
        return m.group(1);
    }

    private static String extract(String body, String field) {
        Matcher m = Pattern.compile("\"" + field + "\":\"([^\"]*)\"").matcher(body);
        assertThat(m.find()).isTrue();
        return m.group(1);
    }
}
