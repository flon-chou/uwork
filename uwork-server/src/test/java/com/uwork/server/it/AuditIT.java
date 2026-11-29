package com.uwork.server.it;

import com.uwork.server.platform.audit.service.AuditService;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.file.Files;
import java.nio.file.Path;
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

/** 邮件管道与审计最小面（软件设计 §7.5「审计」行、§7.13 单管道；Task 9）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AuditIT extends ItBase {

    private static final String EMAIL = "audit-user@example.com";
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
    void fullJourneyWritesAuditRowsForEveryPhase() throws Exception {
        // 注册（成功 1 行 + 无拒绝行）
        registerAccount();
        assertThat(count("account.registered", "success")).isEqualTo(1);
        // 登录失败
        login("wrong-pass-phrase", 401);
        assertThat(count("auth.login", "denied")).isGreaterThanOrEqualTo(1);
        // 登录成功
        login(PASSWORD, 200);
        assertThat(count("auth.login", "success")).isEqualTo(1);
        // 锁定：再失败 3 次累计 4 次（未锁定），第 5 次失败触发锁定
        for (int i = 0; i < 3; i++) {
            login("wrong-pass-phrase", 401);
        }
        login("wrong-pass-phrase", 423);
        assertThat(count("auth.locked", "success")).isEqualTo(1);
        // 解锁（模拟锁定期满）后重置密码
        jdbc.update(
                "UPDATE business_account SET status = 'active', locked_until = NULL"
                        + " WHERE primary_email = ?",
                EMAIL);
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
        assertThat(count("auth.password_reset_requested", "success")).isEqualTo(1);
        assertThat(count("auth.password_reset", "success")).isEqualTo(1);
    }

    @Test
    void auditTableIsAppendOnlyByContract() throws Exception {
        AuditSurface surface = new AuditSurface();
        assertThat(surface.hasWritePathBeyondInsert())
                .as("审计面只允许 INSERT（无 UPDATE/DELETE 代码路径）")
                .isFalse();
        // 注册一条审计后人工 UPDATE 仍可能（DDL 无触发器），但服务面无该路径；
        // 探针同时断言「服务写入的行都有 trace 级 id」以便对账面（阶段 3）接手
        registerAccount();
        Integer total = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event", Integer.class);
        Integer withId = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE LENGTH(id) = 12", Integer.class);
        assertThat(withId).isEqualTo(total);
    }

    private int count(String action, String outcome) {
        Integer n =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = ?"
                                + " AND outcome = ?",
                        Integer.class,
                        action,
                        outcome);
        return n == null ? 0 : n;
    }

    private void login(String password, int expectedStatus) throws Exception {
        mvc.perform(post("/api/v1/auth/login/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\",\"password\":\"" + password + "\"}"))
                .andExpect(status().is(expectedStatus));
    }

    private void registerAccount() throws Exception {
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + EMAIL + "\"}"))
                .andExpect(status().isOk());
        Matcher m = Pattern.compile("\\b(\\d{6})\\b").matcher(mailBox.lastBody());
        assertThat(m.find()).isTrue();
        mvc.perform(post("/api/v1/auth/register/email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"email\":\"" + EMAIL + "\",\"code\":\"" + m.group(1)
                                        + "\",\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isOk());
        mailBox.clear();
    }

    private String resetTokenFromMail() {
        Matcher m =
                Pattern.compile("令牌重置密码（30 分钟内有效）：\\n([A-Za-z0-9_-]{20,})")
                        .matcher(mailBox.lastBody());
        assertThat(m.find()).isTrue();
        return m.group(1);
    }

    /** 代码扫描断言：审计服务不得包含 UPDATE/DELETE system_audit_event 路径。 */
    private static final class AuditSurface {
        boolean hasWritePathBeyondInsert() {
            try {
                Path source =
                        Path.of(
                                "src/main/java/com/uwork/server/platform/audit/service/AuditService.java");
                String code = Files.readString(source);
                return code.contains("UPDATE system_audit_event")
                        || code.contains("DELETE FROM system_audit_event");
            } catch (Exception e) {
                throw new IllegalStateException("无法读取 AuditService 源码", e);
            }
        }
    }
}
