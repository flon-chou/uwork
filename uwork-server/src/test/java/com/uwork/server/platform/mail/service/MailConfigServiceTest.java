package com.uwork.server.platform.mail.service;

import com.uwork.server.platform.mail.dao.MailConfigRepository;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.platform.mail.model.MailMessage;
import com.uwork.server.platform.mail.service.MailConfigService;
import com.uwork.server.platform.mail.service.MailConnectionTester;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.common.TraceContext;
import com.uwork.server.platform.mail.model.MailConfigDO;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.slf4j.MDC;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.http.HttpStatus;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.ObjectMapper;

@ExtendWith(OutputCaptureExtension.class)
class MailConfigServiceTest {

    private static final String SECRET = "secret-never-printed";
    private static final String TRACE_ID = "tra2bcdefghj";
    private static final ChannelKeyCipher CIPHER =
            new ChannelKeyCipher("cEctvwGLXtPnMQ2sJh3Nq1bF0yTaWzDeRkVmQ9HgLmQ=");
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final InMemoryMailConfigRepository repository = new InMemoryMailConfigRepository();
    private final RecordingAuditWriter audit = new RecordingAuditWriter();

    @BeforeEach
    void bindTraceContext() {
        MDC.put(TraceContext.MDC_TRACE_ID, TRACE_ID);
    }

    @AfterEach
    void clearTraceContext() {
        MDC.clear();
    }

    @Test
    void actualSendRejectsNoAuthBeforeAnyEnvelopeCommand(CapturedOutput output) throws Exception {
        try (SmtpTestServer smtp = SmtpTestServer.noAuth()) {
            MailConfigService service = serviceFor(row("127.0.0.1", "user", 1, smtp.port()));
            ApiException failure = catchThrowableOfType(
                    () -> service.send(new MailMessage("recipient@example.com", "subject", "body-marker")),
                    ApiException.class);

            assertThat(failure).isNotNull();
            assertThat(failure.code()).isEqualTo(ApiError.EMAIL_SEND_FAILED);
            assertThat(failure.extraProperties()).containsEntry("stage", "auth").containsEntry("retryable", false);
            assertThat(smtp.mailCommands()).isZero();
            assertThat(smtp.rcptCommands()).isZero();
            assertThat(smtp.dataCommands()).isZero();
            assertThat(output.getOut())
                    .doesNotContain(SECRET)
                    .doesNotContain("recipient@example.com")
                    .doesNotContain("body-marker");
            assertThat(audit.after.get().toString())
                    .doesNotContain(SECRET)
                    .doesNotContain("recipient@example.com")
                    .doesNotContain("body-marker");
        }
    }

    @Test
    void actualSendAuthenticatesAndCompletesLocalSmtpTransaction() throws Exception {
        try (SmtpTestServer smtp = SmtpTestServer.auth()) {
            MailConfigService service = serviceFor(row("127.0.0.1", "user", 1, smtp.port()));
            service.send(new MailMessage("recipient@example.com", "subject", "body-marker"));

            assertThat(smtp.mailCommands()).isEqualTo(1);
            assertThat(smtp.rcptCommands()).isEqualTo(1);
            assertThat(smtp.dataCommands()).isEqualTo(1);
        }
    }

    @Test
    void sendFailedDetailDescribesDeliveryAndStaysSanitized(CapturedOutput output) throws Exception {
        try (SmtpTestServer smtp = SmtpTestServer.authRejectingRecipient()) {
            MailConfigService service = serviceFor(row("127.0.0.1", "user", 1, smtp.port()));
            ApiException failure = catchThrowableOfType(
                    () -> service.send(new MailMessage("recipient@example.com", "subject", "body-marker")),
                    ApiException.class);

            assertThat(failure).isNotNull();
            assertThat(failure.extraProperties()).containsEntry("stage", "smtp").containsEntry("retryable", false);
            assertThat(failure.getMessage()).contains("发送失败").doesNotContain("会话建立失败");
            assertThat(failure.getMessage())
                    .doesNotContain(SECRET)
                    .doesNotContain("recipient@example.com")
                    .doesNotContain("Recipient rejected");
            assertThat(output.getOut())
                    .doesNotContain(SECRET)
                    .doesNotContain("recipient@example.com")
                    .doesNotContain("body-marker");
        }
    }

    @Test
    void legacyRowWithoutUsernameIsReportedIncomplete() throws Exception {
        MailConfigService service = serviceFor(rowWithoutUsername(1));
        Map<String, Object> summary = service.summary();

        assertThat(summary).containsEntry("configured", false).containsEntry("version", 1);
        assertThat(summary.get("missing_fields")).isEqualTo(java.util.List.of("username"));
        assertThat(summary.get("detail").toString()).contains("username").doesNotContain(SECRET);
        assertThat(summary.toString()).doesNotContain(SECRET);
    }

    @Test
    void legacyRowWithoutUsernameFailsAsConfigBeforeNetwork(CapturedOutput output) throws Exception {
        MailConfigService service = serviceFor(rowWithoutUsername(1));
        ApiException failure = catchThrowableOfType(
                () -> service.send(new MailMessage("recipient@example.com", "subject", "body-marker")),
                ApiException.class);

        assertThat(failure).isNotNull();
        assertThat(failure.status()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(failure.extraProperties()).containsEntry("stage", "config").containsEntry("retryable", false);
        assertThat(failure.getMessage()).contains("username").doesNotContain(SECRET);
        assertThat(output.getOut()).doesNotContain(SECRET).doesNotContain("recipient@example.com");
    }

    @Test
    void invalidLegacyHostIsSanitizedInFailureLog(CapturedOutput output) throws Exception {
        String unsafeHost = "smtp://user:" + SECRET + "@example.com";
        MailConfigService service = serviceFor(row(unsafeHost, "user", 1));
        ApiException failure = catchThrowableOfType(
                () -> service.send(new MailMessage("recipient@example.com", "subject", "body-marker")),
                ApiException.class);

        assertThat(failure).isNotNull();
        assertThat(output.getOut())
                .contains("host=[invalid]")
                .doesNotContain(unsafeHost)
                .doesNotContain(SECRET)
                .doesNotContain("recipient@example.com");
    }

    @Test
    void versionConflictCarriesSendFailureDiagnostics() throws Exception {
        MailConfigService service = serviceFor(row("127.0.0.1", "user", 2));
        Map<String, Object> connection = new LinkedHashMap<>();
        connection.put("provider", "custom");
        connection.put("host", "127.0.0.1");
        connection.put("port", 25);
        connection.put("security_mode", "none");
        connection.put("username", "user");

        ApiException failure = catchThrowableOfType(
                () -> service.save(
                        "smtp",
                        MAPPER.readTree(MAPPER.writeValueAsString(connection)),
                        SECRET,
                        "sender@example.com",
                        "UWork",
                        1),
                ApiException.class);

        assertThat(failure).isNotNull();
        assertThat(failure.code()).isEqualTo(ApiError.EMAIL_SEND_FAILED);
        assertThat(failure.status()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(failure.extraProperties()).containsEntry("stage", "config").containsEntry("retryable", false);
        assertThat(failure.extraProperties().get("trace_id")).isEqualTo(TRACE_ID);
    }

    private MailConfigService serviceFor(MailConfigDO row) {
        repository.row = row;
        MockEnvironment environment = new MockEnvironment();
        environment.setActiveProfiles("test");
        return new MailConfigService(
                repository,
                new ObjectProvider<>() {
                    @Override
                    public DevLogMailSender getObject(Object... args) {
                        return null;
                    }

                    @Override
                    public DevLogMailSender getObject() {
                        return null;
                    }

                    @Override
                    public DevLogMailSender getIfAvailable() {
                        return null;
                    }

                    @Override
                    public DevLogMailSender getIfUnique() {
                        return null;
                    }
                },
                environment,
                CIPHER,
                audit,
                MAPPER,
                new MailConnectionTester());
    }

    private MailConfigDO row(String host, String username, int version) throws Exception {
        return row(host, username, version, 25);
    }

    private MailConfigDO row(String host, String username, int version, int port) throws Exception {
        Map<String, Object> connection = new LinkedHashMap<>();
        connection.put("provider", "custom");
        connection.put("host", host);
        connection.put("port", port);
        connection.put("security_mode", "none");
        connection.put("username", username);
        return new MailConfigDO(
                version,
                "smtp",
                MAPPER.writeValueAsString(connection),
                CIPHER.encrypt(SECRET),
                "sender@example.com",
                "UWork",
                "test",
                null);
    }

    private MailConfigDO rowWithoutUsername(int version) throws Exception {
        Map<String, Object> connection = new LinkedHashMap<>();
        connection.put("provider", "custom");
        connection.put("host", "127.0.0.1");
        connection.put("port", 25);
        connection.put("security_mode", "none");
        return new MailConfigDO(
                version,
                "smtp",
                MAPPER.writeValueAsString(connection),
                CIPHER.encrypt(SECRET),
                "sender@example.com",
                "UWork",
                "test",
                null);
    }

    private static final class InMemoryMailConfigRepository extends MailConfigRepository {
        private MailConfigDO row;

        private InMemoryMailConfigRepository() {
            super(null);
        }

        @Override
        public Optional<MailConfigDO> loadLatest() {
            return Optional.ofNullable(row);
        }

        @Override
        public void insert(MailConfigDO row) {
            this.row = row;
        }
    }

    private static final class RecordingAuditWriter implements AuditPort {
        private final AtomicReference<Map<String, Object>> after = new AtomicReference<>();

        private RecordingAuditWriter() {}

        @Override public void append(String a, String acc, String ip, Map<String, Object> d) {}
        @Override public void appendDenied(String a, String acc, String ip, Map<String, Object> d) {}
        @Override public int countLoginDeniedSince(String acc, java.time.Instant since) { return 0; }
        @Override public int countLoginAttemptsFromIp(String a, java.time.Instant since, String ip) { return 0; }
        @Override public void deniedAccess(String accountId, String path) {}
        @Override public void denied(String action, String subjectType, String subjectId, Map<String, Object> detail) {}
        @Override
        public void write(
                String action,
                String subjectType,
                String subjectId,
                Map<String, Object> before,
                Map<String, Object> after) {
            this.after.set(after);
        }
    }
}
