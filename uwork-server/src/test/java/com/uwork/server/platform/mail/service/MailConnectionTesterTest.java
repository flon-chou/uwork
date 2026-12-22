package com.uwork.server.platform.mail.service;

import com.uwork.server.common.TraceContext;
import com.uwork.server.platform.mail.manager.EmailConnection;
import com.uwork.server.platform.mail.model.MailTestResult;
import com.uwork.server.platform.mail.service.MailConnectionTester;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import java.net.ServerSocket;
import java.net.SocketTimeoutException;
import java.util.Properties;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.slf4j.MDC;
import tools.jackson.databind.json.JsonMapper;

class MailConnectionTesterTest {

    private static final String SECRET = "secret-never-printed";
    private static final String TRACE_ID = "tra2bcdefghj";

    private final MailConnectionTester tester = new MailConnectionTester();

    @BeforeEach
    void bindTraceContext() {
        MDC.put(TraceContext.MDC_TRACE_ID, TRACE_ID);
    }

    @AfterEach
    void clearTraceContext() {
        MDC.clear();
    }

    @Test
    void classifiesMissingAuthAsAuthStageWithoutLeakingCredential() {
        try (SmtpTestServer smtp = SmtpTestServer.noAuth()) {
            MailTestResult result = tester.testConnection(
                    new EmailConnection("custom", "127.0.0.1", smtp.port(), "none", "user"), SECRET);
            assertThat(result.ok()).isFalse();
            assertThat(result.stage()).isEqualTo("auth");
            assertThat(result.retryable()).isFalse();
            assertThat(result.detail()).doesNotContain(SECRET);
            assertThat(result.traceId()).isEqualTo(TRACE_ID);
            assertThat(result.latencyMs()).isGreaterThanOrEqualTo(0);
            assertThat(smtp.mailCommands()).isZero();
        } catch (Exception e) {
            throw new AssertionError("本地 SMTP 夹具应可创建并关闭", e);
        }
    }

    @Test
    void authenticatesWithoutSendingMailAndReturnsSafeSuccess() {
        try (SmtpTestServer smtp = SmtpTestServer.auth()) {
            MailTestResult result = tester.testConnection(
                    new EmailConnection("custom", "127.0.0.1", smtp.port(), "none", "user"), SECRET);
            assertThat(result.ok()).isTrue();
            assertThat(result.stage()).isEqualTo("smtp");
            assertThat(result.retryable()).isFalse();
            assertThat(result.traceId()).isEqualTo(TRACE_ID);
            assertThat(result.latencyMs()).isGreaterThanOrEqualTo(0);
            assertThat(result.detail()).doesNotContain(SECRET).contains("不代表收件箱送达");
            assertThat(smtp.mailCommands()).isZero();
        } catch (Exception e) {
            throw new AssertionError("本地 SMTP 夹具应可创建并关闭", e);
        }
    }

    @Test
    void classifiesRefusedConnectionAsRetryableTcpStage() throws Exception {
        int port;
        try (ServerSocket socket = new ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))) {
            port = socket.getLocalPort();
        }
        MailTestResult result = tester.testConnection(
                new EmailConnection("custom", "127.0.0.1", port, "none", "user"), SECRET);
        assertThat(result.ok()).isFalse();
        assertThat(result.stage()).isEqualTo("tcp");
        assertThat(result.retryable()).isTrue();
        assertThat(result.detail()).doesNotContain(SECRET);
    }

    @Test
    void classifiesPlaintextServerAsTlsStageWhenSslRequired() {
        try (SmtpTestServer smtp = SmtpTestServer.noAuth()) {
            MailTestResult result = tester.testConnection(
                    new EmailConnection("custom", "127.0.0.1", smtp.port(), "ssl", "user"), SECRET);
            assertThat(result.ok()).isFalse();
            assertThat(result.stage()).isEqualTo("tls");
            assertThat(result.detail()).doesNotContain(SECRET);
        } catch (Exception e) {
            throw new AssertionError("本地 SMTP 夹具应可创建并关闭", e);
        }
    }

    @Test
    void classifiesUnavailableStartTlsAsNonRetryableTlsStage() {
        try (SmtpTestServer smtp = SmtpTestServer.noAuth()) {
            MailTestResult result = tester.testConnection(
                    new EmailConnection("custom", "127.0.0.1", smtp.port(), "starttls", "user"), SECRET);
            assertThat(result.ok()).isFalse();
            assertThat(result.stage()).isEqualTo("tls");
            assertThat(result.retryable()).isFalse();
            assertThat(result.detail()).doesNotContain(SECRET).doesNotContain("STARTTLS is required");
            assertThat(smtp.mailCommands()).isZero();
        } catch (Exception e) {
            throw new AssertionError("本地 SMTP 夹具应可创建并关闭", e);
        }
    }

    @Test
    void classifiesSocketTimeoutAsRetryableTcpStage() {
        SocketTimeoutException timeout = new SocketTimeoutException("Read timed out");
        Throwable wrapped = new jakarta.mail.MessagingException("SMTP 读取超时", timeout);
        assertThat(MailConnectionTester.stageOf(timeout)).isEqualTo("tcp");
        assertThat(MailConnectionTester.stageOf(wrapped)).isEqualTo("tcp");
        assertThat(MailConnectionTester.retryable("tcp", wrapped)).isTrue();
    }

    @Test
    void startTlsUsesAngusSharedServerIdentityProperty() {
        EmailConnection connection =
                new EmailConnection("custom", "smtp.example.com", 587, "starttls", "user");
        assertThat(tester.smtpProperties(connection).getProperty("mail.smtp.ssl.checkserveridentity"))
                .isEqualTo("true");
    }

    @Test
    void startTlsRejectsHostnameMismatchEvenWhenLocalCertificateIsTrusted() {
        MailConnectionTester trustingTester = trustingLocalCertificate();
        try (SmtpTestServer smtp = SmtpTestServer.startTlsWithMismatchedCertificate()) {
            MailTestResult result = trustingTester.testConnection(
                    new EmailConnection("custom", "127.0.0.1", smtp.port(), "starttls", "user"), SECRET);
            assertThat(result.ok()).isFalse();
            assertThat(result.stage()).isEqualTo("tls");
            assertThat(result.retryable()).isFalse();
            assertThat(result.detail()).doesNotContain(SECRET).doesNotContain("smtp.test.invalid");
            assertThat(smtp.mailCommands()).isZero();
        } catch (Exception e) {
            throw new AssertionError("本地 SMTP TLS 夹具应可创建并关闭", e);
        }
    }

    @Test
    void implicitTlsRejectsHostnameMismatchEvenWhenLocalCertificateIsTrusted() {
        MailConnectionTester trustingTester = trustingLocalCertificate();
        try (SmtpTestServer smtp = SmtpTestServer.sslWithMismatchedCertificate()) {
            MailTestResult result = trustingTester.testConnection(
                    new EmailConnection("custom", "127.0.0.1", smtp.port(), "ssl", "user"), SECRET);
            assertThat(result.ok()).isFalse();
            assertThat(result.stage()).isEqualTo("tls");
            assertThat(result.retryable()).isFalse();
            assertThat(result.detail()).doesNotContain(SECRET);
            assertThat(smtp.mailCommands()).isZero();
        } catch (Exception e) {
            throw new AssertionError("本地 SMTP TLS 夹具应可创建并关闭", e);
        }
    }

    @ParameterizedTest
    @MethodSource("invalidConnections")
    void rejectsInvalidConnectionBeforeNetwork(EmailConnection connection) {
        assertThatIllegalArgumentException().isThrownBy(() -> tester.testConnection(connection, SECRET));
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "user@example.com",
        "user:secret@example.com",
        "smtp://user:secret@example.com",
        "https://example.com/path",
        "example.com/path",
        "example.com:587",
        "example.com?credential=secret",
        "example.com#secret",
        "smtp.example.com\\path"
    })
    void rejectsUnsafeHostSyntaxBeforeNetwork(String host) {
        assertThatIllegalArgumentException()
                .isThrownBy(() -> MailConnectionTester.validateConnection(
                        new EmailConnection("custom", host, 25, "none", "user")))
                .withMessageContaining("host");
    }

    private static MailConnectionTester trustingLocalCertificate() {
        return new MailConnectionTester() {
            @Override
            Properties smtpProperties(EmailConnection connection) {
                Properties properties = super.smtpProperties(connection);
                properties.put("mail.smtp.ssl.trust", "*");
                return properties;
            }
        };
    }

    static Stream<EmailConnection> invalidConnections() {
        return Stream.of(
                new EmailConnection(null, "127.0.0.1", 25, "none", "user"),
                new EmailConnection("unknown", "127.0.0.1", 25, "none", "user"),
                new EmailConnection("custom", "", 25, "none", "user"),
                new EmailConnection("custom", "bad host", 25, "none", "user"),
                new EmailConnection("custom", "127.0.0.1", 0, "none", "user"),
                new EmailConnection("custom", "127.0.0.1", 65_536, "none", "user"),
                new EmailConnection("custom", "127.0.0.1", 25, null, "user"),
                new EmailConnection("custom", "127.0.0.1", 25, "plain", "user"),
                new EmailConnection("custom", "127.0.0.1", 587, "ssl", "user"),
                new EmailConnection("custom", "127.0.0.1", 465, "starttls", "user"),
                new EmailConnection("qq", "smtp.qq.com", 25, "none", "user"));
    }

    @Test
    void rejectsMissingUsernameOrCredential() {
        assertThatIllegalArgumentException()
                .isThrownBy(() -> tester.testConnection(
                        new EmailConnection("custom", "127.0.0.1", 25, "none", ""), SECRET))
                .withMessageContaining("username");
        assertThatIllegalArgumentException()
                .isThrownBy(() -> tester.testConnection(
                        new EmailConnection("custom", "127.0.0.1", 25, "none", "user"), " "));
    }

    @Test
    void classifiesSendFailedAsSmtpStage() {
        assertThat(MailConnectionTester.stageOf(new jakarta.mail.SendFailedException())).isEqualTo("smtp");
    }

    @Test
    void serializesDiagnosticFieldsWithSnakeCaseNames() {
        MailTestResult result = new MailTestResult(false, "auth", 12, "trace-1", false, "认证失败");
        String json = JsonMapper.builder().build().writeValueAsString(result);
        assertThat(json).contains("\"latency_ms\":12").contains("\"trace_id\":\"trace-1\"");
        assertThat(json).doesNotContain("latencyMs").doesNotContain("traceId");
    }
}
