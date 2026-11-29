package com.uwork.server.it;

import com.uwork.server.platform.mail.dao.MailConfigRepository;
import com.uwork.server.common.ChannelKeyCipher;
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
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.platform.mail.service.SmtpTestServer;

/**
 * 邮件配置管理面（US-PLT-19 后端）：完整发件邮箱严格校验、凭证永不回显（红负例）、
 * 测试发送经 dev 投递器收件、配置变更立即切通道、失败注入 EMAIL_SEND_FAILED＋审计。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
@ExtendWith(OutputCaptureExtension.class)
class MailConfigIT extends ItBase {

    private static final String SECRET = "smtp-secret-credential-XYZ";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;
    @Autowired ChannelKeyCipher cipher;
    @Autowired com.uwork.server.platform.mail.dao.MailConfigRepository configs;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM system_email_config");
        mailBox.clear();
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "mail-op@example.com");
    }

    @Test
    void listsProviderPresetsWithOnlySafeFields() throws Exception {
        MvcResult result = mvc.perform(get("/api/v1/admin/email-presets")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(4))
                .andExpect(jsonPath("$[0].provider").value("qq"))
                .andExpect(jsonPath("$[0].host").value("smtp.qq.com"))
                .andExpect(jsonPath("$[0].port").value(465))
                .andExpect(jsonPath("$[0].security_mode").value("ssl"))
                .andExpect(jsonPath("$[1].provider").value("163"))
                .andExpect(jsonPath("$[1].host").value("smtp.163.com"))
                .andExpect(jsonPath("$[1].port").value(465))
                .andExpect(jsonPath("$[1].security_mode").value("ssl"))
                .andExpect(jsonPath("$[2].provider").value("outlook"))
                .andExpect(jsonPath("$[2].label").value("Microsoft 365 / Office 365"))
                .andExpect(jsonPath("$[2].host").value("smtp.office365.com"))
                .andExpect(jsonPath("$[2].port").value(587))
                .andExpect(jsonPath("$[2].security_mode").value("starttls"))
                .andExpect(jsonPath("$[3].provider").value("custom"))
                .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(SECRET)
                .doesNotContain("username")
                .doesNotContain("credential")
                .doesNotContain("from_email");
    }

    @Test
    void connectionTestClassifiesLocalNoAuthWithoutLeakingCredential() throws Exception {
        try (SmtpTestServer smtp = SmtpTestServer.noAuth()) {
            MvcResult result = mvc.perform(post("/api/v1/admin/email-config/connection-test")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(connectionBody("custom", "127.0.0.1", smtp.port(), "none")))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(false))
                    .andExpect(jsonPath("$.stage").value("auth"))
                    .andExpect(jsonPath("$.latency_ms").value(org.hamcrest.Matchers.greaterThanOrEqualTo(0)))
                    .andExpect(jsonPath("$.trace_id").isNotEmpty())
                    .andExpect(jsonPath("$.retryable").value(false))
                    .andReturn();
            assertThat(result.getResponse().getContentAsString())
                    .doesNotContain(SECRET)
                    .doesNotContain("AUTH not advertised")
                    .doesNotContain("smtp-user@example.com");
            assertThat(smtp.mailCommands()).isZero();
        }
    }

    @Test
    void connectionTestAuthenticatesWithoutSendingMail() throws Exception {
        try (SmtpTestServer smtp = SmtpTestServer.auth()) {
            mvc.perform(post("/api/v1/admin/email-config/connection-test")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(connectionBody("custom", "127.0.0.1", smtp.port(), "none")))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(true))
                    .andExpect(jsonPath("$.stage").value("smtp"))
                    .andExpect(jsonPath("$.trace_id").isNotEmpty())
                    .andExpect(jsonPath("$.detail").value(containsString("不代表收件箱送达")));
            assertThat(smtp.mailCommands()).isZero();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "{}",
        "null",
        "{\"provider\":\"custom\",\"host\":\"127.0.0.1\",\"port\":25,\"security_mode\":\"none\"}",
        "{\"provider\":\"custom\",\"host\":\"127.0.0.1\",\"port\":25,\"username\":\"user@example.com\"}",
        "{\"host\":\"127.0.0.1\",\"port\":25,\"security_mode\":\"none\",\"username\":\"user@example.com\"}"
    })
    void missingConnectionFieldsReturnBadRequestInsteadOfServerError(String connectionJson) throws Exception {
        String body = "{\"provider_type\":\"smtp\",\"connection\":" + connectionJson
                + ",\"credential\":\"" + SECRET + "\",\"from_email\":\"sender@example.com\"}";
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").isNotEmpty());
        mvc.perform(post("/api/v1/admin/email-config/connection-test")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"connection\":" + connectionJson + ",\"credential\":\"" + SECRET + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").isNotEmpty());
        assertThat(configs.loadLatest()).isEmpty();
    }

    @Test
    void legacyRowWithoutUsernameIsIncompleteAndDiagnosedBeforeSending() throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("sender@example.com", "127.0.0.1", 25)))
                .andExpect(status().isOk());
        jdbc.update("UPDATE system_email_config SET connection = JSON_REMOVE(connection, '$.username')");

        mvc.perform(get("/api/v1/admin/mail-config/summary")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(false))
                .andExpect(jsonPath("$.missing_fields[0]").value("username"))
                .andExpect(jsonPath("$.detail").value(containsString("username")));
        MvcResult result = mvc.perform(post("/api/v1/admin/email-config/test")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"to\":\"ops@example.com\"}"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("EMAIL_SEND_FAILED"))
                .andExpect(jsonPath("$.stage").value("config"))
                .andExpect(jsonPath("$.retryable").value(false))
                .andExpect(jsonPath("$.trace_id").isNotEmpty())
                .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .contains("username")
                .doesNotContain(SECRET)
                .doesNotContain("ops@example.com");
    }

    @Test
    void connectionTestRejectsUnsafeSecurityModeBeforeNetwork() throws Exception {
        mvc.perform(post("/api/v1/admin/email-config/connection-test")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(connectionBody("qq", "smtp.qq.com", 25, "none")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("none")));
        assertThat(configs.loadLatest()).isEmpty();
    }

    @Test
    void savesRejectApiProviderTypeBeforePersisting() throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSONUtil.toJsonStr(Map.of(
                                "provider_type", "api",
                                "connection", Map.of(
                                        "provider", "custom",
                                        "host", "127.0.0.1",
                                        "port", 25,
                                        "security_mode", "none",
                                        "username", "smtp-user@example.com"),
                                "from_email", "sender@mail.uwork.example"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("provider_type")));
        assertThat(configs.loadLatest()).isEmpty();
    }

    @Test
    void savesRejectIncompatibleSecurityModeAndPortBeforePersisting() throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("sender@mail.uwork.example", "127.0.0.1", 587, "ssl")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("security_mode")));
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("sender@mail.uwork.example", "127.0.0.1", 465, "starttls")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("security_mode")));
        assertThat(configs.loadLatest()).isEmpty();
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
    void savesCanonicalConnectionWhitelistWithoutNestedSecrets() throws Exception {
        Map<String, Object> connection = new LinkedHashMap<>();
        connection.put("provider", "custom");
        connection.put("host", "127.0.0.1");
        connection.put("port", 25);
        connection.put("security_mode", "none");
        connection.put("username", "smtp-user@example.com");
        connection.put("credential", SECRET);
        connection.put("password", SECRET);
        connection.put("from_email", "nested@example.com");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("provider_type", "smtp");
        body.put("connection", connection);
        body.put("credential", SECRET);
        body.put("from_email", "sender@mail.uwork.example");

        MvcResult result = mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSONUtil.toJsonStr(body)))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(SECRET)
                .doesNotContain("nested@example.com");
        String storedConnection = configs.loadLatest().orElseThrow().connectionJson();
        assertThat(storedConnection)
                .contains("provider")
                .contains("security_mode")
                .doesNotContain(SECRET)
                .doesNotContain("password")
                .doesNotContain("credential")
                .doesNotContain("from_email");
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
                .andExpect(jsonPath("$.connection.provider").value("custom"))
                .andExpect(jsonPath("$.connection.host").value("smtp.qq.com"))
                .andExpect(jsonPath("$.connection.port").value(587))
                .andExpect(jsonPath("$.connection.security_mode").value("starttls"))
                .andExpect(jsonPath("$.connection.starttls").doesNotExist())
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
                                "connection", Map.of(
                                        "provider", "custom",
                                        "host", "smtp.qq.com",
                                        "port", 25,
                                        "security_mode", "none",
                                        "username", "smtp-user@example.com"),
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
        assertThat(result.getResponse().getContentAsString())
                .contains("dev 日志投递器兜底")
                .contains("不代表收件箱送达");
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
        MvcResult result = mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"after@example.com\"}"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.code").value("EMAIL_SEND_FAILED"))
                .andExpect(jsonPath("$.stage").value("tcp"))
                .andExpect(jsonPath("$.retryable").value(true))
                .andExpect(jsonPath("$.trace_id").isNotEmpty())
                .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(SECRET)
                .doesNotContain("after@example.com")
                .doesNotContain("Connection refused");
        assertThat(mailBox.lastBody()).isEmpty();
        // 失败审计只保留阶段与异常类型，不含收件地址、正文或凭证。
        Integer failed = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.email.delivery-failed'",
                Integer.class);
        assertThat(failed).isEqualTo(1);
        String metadata = jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event WHERE action = 'admin.email.delivery-failed'",
                String.class);
        assertThat(metadata)
                .contains("stage")
                .contains("trace_id")
                .contains("exception_type")
                .doesNotContain("after@example.com")
                .doesNotContain("验证码")
                .doesNotContain(SECRET);
    }

    @Test
    void testSendFailureInjectionsSurfaceEmailSendFailed(CapturedOutput output) throws Exception {
        mvc.perform(put("/api/v1/admin/email-config")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(configBody("sender@mail.uwork.example", "127.0.0.1", 2526)))
                .andExpect(status().isOk());
        MvcResult result = mvc.perform(post("/api/v1/admin/email-config/test")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"to\":\"ops@example.com\"}"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.code").value("EMAIL_SEND_FAILED"))
                .andExpect(jsonPath("$.stage").value("tcp"))
                .andExpect(jsonPath("$.retryable").value(true))
                .andExpect(jsonPath("$.trace_id").isNotEmpty())
                .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain(SECRET)
                .doesNotContain("ops@example.com")
                .doesNotContain("Connection refused");
        Integer failed = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.email-config.test-failed'",
                Integer.class);
        assertThat(failed).isEqualTo(1);
        String metadata = jdbc.queryForObject(
                "SELECT metadata FROM system_audit_event WHERE action = 'admin.email-config.test-failed'",
                String.class);
        assertThat(metadata)
                .contains("stage")
                .contains("trace_id")
                .doesNotContain("ops@example.com")
                .doesNotContain("UWork 测试邮件")
                .doesNotContain(SECRET);
        assertThat(output.getOut())
                .contains("邮件投递失败")
                .contains("trace_id=")
                .contains("stage=tcp")
                .contains("host=127.0.0.1")
                .contains("port=2526")
                .contains("exception=")
                .doesNotContain(SECRET)
                .doesNotContain("ops@example.com");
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
                "provider", "custom",
                "host", host,
                "port", port,
                "security_mode", securityMode,
                "username", "smtp-user@example.com"));
        if (credential != null) {
            body.put("credential", credential);
        }
        body.put("from_email", fromEmail);
        body.put("from_display", "UWork");
        return JSONUtil.toJsonStr(body);
    }

    private static String connectionBody(String provider, String host, int port, String securityMode) {
        return JSONUtil.toJsonStr(Map.of(
                "connection", Map.of(
                        "provider", provider,
                        "host", host,
                        "port", port,
                        "security_mode", securityMode,
                        "username", "smtp-user@example.com"),
                "credential", SECRET));
    }
}
