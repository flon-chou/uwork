package com.uwork.server.mail;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import java.net.ServerSocket;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import tools.jackson.databind.json.JsonMapper;

class MailConnectionTesterTest {

    private static final String SECRET = "secret-never-printed";

    private final MailConnectionTester tester = new MailConnectionTester();

    @Test
    void classifiesMissingAuthAsAuthStageWithoutLeakingCredential() {
        try (SmtpTestServer smtp = SmtpTestServer.noAuth()) {
            MailTestResult result = tester.testConnection(
                    new EmailConnection("custom", "127.0.0.1", smtp.port(), "none", "user"), SECRET);
            assertThat(result.ok()).isFalse();
            assertThat(result.stage()).isEqualTo("auth");
            assertThat(result.retryable()).isFalse();
            assertThat(result.detail()).doesNotContain(SECRET);
            assertThat(result.traceId()).isNotBlank();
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
            assertThat(result.traceId()).isNotBlank();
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

    @ParameterizedTest
    @MethodSource("invalidConnections")
    void rejectsInvalidConnectionBeforeNetwork(EmailConnection connection) {
        assertThatIllegalArgumentException().isThrownBy(() -> tester.testConnection(connection, SECRET));
    }

    static Stream<EmailConnection> invalidConnections() {
        return Stream.of(
                new EmailConnection("unknown", "127.0.0.1", 25, "none", "user"),
                new EmailConnection("custom", "", 25, "none", "user"),
                new EmailConnection("custom", "bad host", 25, "none", "user"),
                new EmailConnection("custom", "127.0.0.1", 0, "none", "user"),
                new EmailConnection("custom", "127.0.0.1", 65_536, "none", "user"),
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
