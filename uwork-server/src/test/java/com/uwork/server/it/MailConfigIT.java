package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.json.JSONUtil;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.mail.DevLogMailSender;

/**
 * 邮件配置管理面（US-PLT-19 后端）：完整发件邮箱严格校验、凭证永不回显（红负例）、
 * 测试发送经 dev 投递器收件、配置变更立即切通道、失败注入 EMAIL_SEND_FAILED＋审计。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class MailConfigIT extends ItBase {

    private static final String SECRET = "smtp-secret-credential-XYZ";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;
    @Autowired com.uwork.server.gateway.ChannelKeyCipher cipher;
    @Autowired com.uwork.server.mail.MailConfigRepository configs;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM system_email_config");
        mailBox.clear();
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "mail-op@example.com");
    }

    @Test
    void savesFullSenderEmailAndEchoesItWithoutCredential() throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("463467022@qq.com", "smtp.qq.com", 587, "starttls")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.from_email").value("463467022@qq.com"))
                .andExpect(jsonPath("$.from_domain").doesNotExist());
        assertThat(configs.loadLatest().orElseThrow().fromEmail()).isEqualTo("463467022@qq.com");
    }

    @Test
    void savedCredentialNeverEchoesInAnyResponse() throws Exception {
        MvcResult result = mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("sender@mail.uwork.example", "127.0.0.1", 25, "none")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.provider_type").value("smtp"))
                .andExpect(jsonPath("$.credential_configured").value(true))
                .andReturn();
        // 红负例：响应全文不含凭证串，也不保留旧字段别名
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(SECRET)
                .doesNotContain("from_domain");
        // 落库为信封密文
        byte[] stored = configs.loadLatest().orElseThrow().credentialCipher();
        assertThat(new String(stored)).doesNotContain(SECRET);
        // 审计行 metadata 无凭证（白名单断言）
        String metadata = jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event WHERE action = 'admin.email-config.updated'",
                String.class);
        assertThat(metadata).doesNotContain(SECRET).doesNotContain("from_domain");
        assertThat(metadata).contains("\"after\"").contains("from_email");
        String actorId = jdbc.queryForObject(
                "SELECT actor_id FROM system_audit_event WHERE action = 'admin.email-config.updated'",
                String.class);
        assertThat(actorId).isNotBlank();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = "   ")
    void omittedOrBlankCredentialPreservesStoredEnvelope(String credential) throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("sender@mail.uwork.example", "127.0.0.1", 25)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1));
        byte[] originalCipher = configs.loadLatest().orElseThrow().credentialCipher();
        assertThat(cipher.decrypt(originalCipher)).isEqualTo(SECRET);

        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody(
                                "sender@mail.uwork.example", "127.0.0.1", 25, "none", credential)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.credential_configured").value(true));

        byte[] storedCipher = configs.loadLatest().orElseThrow().credentialCipher();
        assertThat(storedCipher).containsExactly(originalCipher);
        assertThat(cipher.decrypt(storedCipher)).isEqualTo(SECRET);
    }

    @Test
    void summaryEchoesNonSecretConnectionButNeverCredential() throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("sender@qq.com", "smtp.qq.com", 587, "starttls")))
                .andExpect(status().isOk());

        MvcResult result = mvc.perform(get("/api/v1/admin/mail-config/summary")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connection.host").value("smtp.qq.com"))
                .andExpect(jsonPath("$.connection.port").value(587))
                .andExpect(jsonPath("$.connection.starttls").value(true))
                .andExpect(jsonPath("$.connection.username").value("smtp-user@example.com"))
                .andExpect(jsonPath("$.from_email").value("sender@qq.com"))
                .andExpect(jsonPath("$.from_domain").doesNotExist())
                .andExpect(jsonPath("$.credential_configured").value(true))
                .andReturn();
        assertThat(result.getResponse().getContentAsString()).doesNotContain(SECRET);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "qq.com",
        "sender@@qq.com",
        "UWork <sender@qq.com>",
        " sender@qq.com ",
        "sender@qq.com\r\nBcc: victim@example.com"
    })
    void fromEmailRejectsInvalidAddressBeforeSaving(String fromEmail) throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody(fromEmail, "smtp.qq.com", 25, "none")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("from_email")));
        assertThat(configs.loadLatest()).isEmpty();
    }

    @Test
    void legacyFromDomainAliasIsRejectedBeforeSaving() throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSONUtil.toJsonStr(Map.of(
                                "provider_type", "smtp",
                                "connection", Map.of("host", "smtp.qq.com", "port", 25),
                                "from_domain", "sender@qq.com",
                                "from_display", "UWork"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("from_email")));
        assertThat(configs.loadLatest()).isEmpty();
    }

    @Test
    void testSendDeliversViaDevFallbackAndEchoesResult() throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/email-config/test")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"to\":\"ops@example.com\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andReturn();
        assertThat(result.getResponse().getContentAsString()).contains("dev 日志投递器兜底");
        assertThat(mailBox.lastBody()).contains("测试邮件");
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.email-config.tested'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
    }

    @Test
    void configChangeSwitchesChannelImmediately() throws Exception {
        // 未配置：验证码邮件走 dev 投递器
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"before@example.com\"}"))
                .andExpect(status().isOk());
        assertThat(mailBox.lastBody()).contains("验证码");
        // 保存配置（不可达 SMTP）→ 后续邮件立即走新配置（dev 信箱不再收件）
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("sender@mail.uwork.example", "127.0.0.1", 2525)))
                .andExpect(status().isOk());
        mailBox.clear();
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"after@example.com\"}"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.code").value("EMAIL_SEND_FAILED"));
        assertThat(mailBox.lastBody()).isEmpty();
        // 失败审计行存在
        Integer failed = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.email.delivery-failed'",
                Integer.class);
        assertThat(failed).isEqualTo(1);
    }

    @Test
    void testSendFailureInjectionsSurfaceEmailSendFailed() throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("sender@mail.uwork.example", "127.0.0.1", 2526)))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/email-config/test")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"to\":\"ops@example.com\"}"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.code").value("EMAIL_SEND_FAILED"));
        Integer failed = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.email-config.test-failed'",
                Integer.class);
        assertThat(failed).isEqualTo(1);
    }

    private static String configBody(String fromEmail, String host, int port) {
        return configBody(fromEmail, host, port, "none");
    }

    private static String configBody(String fromEmail, String host, int port, String securityMode) {
        return configBody(fromEmail, host, port, securityMode, SECRET);
    }

    private static String configBody(
            String fromEmail, String host, int port, String securityMode, String credential) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("provider_type", "smtp");
        body.put("connection", Map.of(
                "host", host,
                "port", port,
                "starttls", "starttls".equals(securityMode),
                "username", "smtp-user@example.com"));
        if (credential != null) {
            body.put("credential", credential);
        }
        body.put("from_email", fromEmail);
        body.put("from_display", "UWork");
        return JSONUtil.toJsonStr(body);
    }
}
