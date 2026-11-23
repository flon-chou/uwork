package com.uwork.server.mail;

import com.uwork.server.admin.AdminContext;
import com.uwork.server.admin.AdminAuditWriter;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.gateway.ChannelKeyCipher;
import com.uwork.server.mail.MailConfigRepository.MailConfigRow;
import com.uwork.server.shared.ShortId;
import jakarta.mail.Authenticator;
import jakarta.mail.Message;
import jakarta.mail.PasswordAuthentication;
import jakarta.mail.Session;
import jakarta.mail.Transport;
import jakarta.mail.internet.AddressException;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Properties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 邮件配置与发送（US-PLT-19；§7.13 Q-5 裁定：配置落 system_email_config 版本化行）：
 * 发送器运行时读配置行——未配置回落 DevLogMailSender（dev 兜底）；凭证信封加密（复用 ChannelKeyCipher
 * 形制与主密钥）永不回显；配置变更对后续邮件立即生效（在途重试按旧配置）。
 */
@Service
public class MailConfigService implements MailSender {

    private static final Logger log = LoggerFactory.getLogger(MailConfigService.class);

    private final MailConfigRepository configs;
    /** dev 投递器兜底（仅 default/dev/test profile 装配；生产未配置显式失败，不冒充成功）。 */
    private final org.springframework.beans.factory.ObjectProvider<DevLogMailSender> devFallback;
    private final boolean devProfile;
    private final ChannelKeyCipher cipher;
    private final AdminAuditWriter audit;
    private final ObjectMapper mapper;

    public MailConfigService(
            MailConfigRepository configs,
            org.springframework.beans.factory.ObjectProvider<DevLogMailSender> devFallback,
            org.springframework.core.env.Environment environment,
            ChannelKeyCipher cipher,
            AdminAuditWriter audit,
            ObjectMapper mapper) {
        this.configs = configs;
        this.devFallback = devFallback;
        this.devProfile = environment.getActiveProfiles().length == 0
                || java.util.Arrays.stream(environment.getActiveProfiles())
                        .anyMatch(p -> p.equals("dev") || p.equals("test") || p.equals("default"));
        this.cipher = cipher;
        this.audit = audit;
        this.mapper = mapper;
    }

    /** 保存（版本化新行；PUT 响应含摘要、凭证永不回显）。 */
    public Map<String, Object> save(
            String providerType,
            JsonNode connection,
            String credential,
            String fromEmail,
            String fromDisplay,
            Integer expectedVersion) {
        if (!"smtp".equals(providerType)) {
            throw new IllegalArgumentException("provider_type 仅允许 smtp");
        }
        EmailConnection emailConnection = connectionFrom(connection);
        MailConnectionTester.validateConnection(emailConnection);
        String canonicalConnection = mapper.writeValueAsString(connectionView(emailConnection));
        if (fromEmail == null || fromEmail.isBlank()) {
            throw new IllegalArgumentException("from_email 必填");
        }
        if (fromEmail.length() > 320 || !fromEmail.equals(fromEmail.strip())) {
            throw new IllegalArgumentException("from_email 必须是完整发件邮箱");
        }
        try {
            InternetAddress address = new InternetAddress(fromEmail, true);
            String parsed = address.getAddress();
            if (parsed == null || !fromEmail.equals(parsed) || parsed.lastIndexOf('@') <= 0) {
                throw new IllegalArgumentException("from_email 必须是完整发件邮箱");
            }
        } catch (AddressException e) {
            throw new IllegalArgumentException("from_email 必须是完整发件邮箱", e);
        }
        MailConfigRow before = configs.loadLatest().orElse(null);
        // T12 配置-2：旧版本更新冲突明确（并发保存不覆盖新值）
        if (expectedVersion != null && before != null && before.version() != expectedVersion) {
            throw new ApiException(
                    ApiError.EMAIL_SEND_FAILED,
                    org.springframework.http.HttpStatus.CONFLICT,
                    "邮件配置版本冲突（当前 " + before.version() + "，请求基于 " + expectedVersion + "）");
        }
        int nextVersion = (before == null ? 0 : before.version()) + 1;
        // 留空编辑不误清空：credential 缺省直接沿用既有密文，不再次加密
        byte[] credentialCipher =
                (credential == null || credential.isBlank())
                        ? (before == null ? cipher.encrypt("") : before.credentialCipher())
                        : cipher.encrypt(credential);
        configs.insert(
                new MailConfigRow(
                        nextVersion,
                        providerType,
                        canonicalConnection,
                        credentialCipher,
                        fromEmail,
                        fromDisplay == null || fromDisplay.isBlank() ? "UWork" : fromDisplay,
                        AdminContext.operatorIdOrNull() == null ? "unknown" : AdminContext.operatorIdOrNull(),
                        null));
        audit.write(
                "admin.email-config.updated",
                "email_config",
                String.valueOf(nextVersion),
                before == null ? null : summaryOf(before),
                summaryOf(configs.loadLatest().orElseThrow()));
        return summary();
    }

    /** 当前摘要（GET 未登记——PUT 响应与内部复用；凭证字段仅「已配置」）。 */
    public Map<String, Object> summary() {
        return configs.loadLatest().map(this::summaryOf)
                .orElseGet(() -> Map.of("configured", false));
    }

    private Map<String, Object> summaryOf(MailConfigRow row) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("configured", true);
        view.put("version", row.version());
        view.put("provider_type", row.providerType());
        JsonNode connection = mapper.readTree(row.connectionJson());
        view.put("connection", connectionView(storedConnection(connection)));
        view.put("from_email", row.fromEmail());
        view.put("from_display", row.fromDisplay());
        view.put("updated_by", row.updatedBy());
        view.put("updated_at", row.updatedAt() == null ? null : row.updatedAt().toInstant());
        view.put("credential_configured",
                row.credentialCipher() != null && row.credentialCipher().length > 0);
        return view;
    }

    /** 发送：读当前配置行——未配置仅 dev 兜底日志投递；非 dev 显式失败不冒充成功（T12 配置-1）。 */
    @Override
    public void send(MailMessage message) {
        MailConfigRow row = configs.loadLatest().orElse(null);
        if (row == null) {
            DevLogMailSender fallback = devFallback.getIfAvailable();
            if (devProfile && fallback != null) {
                fallback.send(message);
                return;
            }
            throw new ApiException(
                    ApiError.EMAIL_SEND_FAILED,
                    org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE,
                    "邮件通道未配置（非开发环境不回落日志投递器）");
        }
        deliver(row, message);
    }

    /** 测试发送（POST /api/v1/admin/email-config/test）：实际发送一封并回显结果。 */
    public Map<String, Object> testSend(String to) {
        MailMessage message =
                new MailMessage(to, "UWork 测试邮件", "这是一封管理端发出的测试邮件（US-PLT-19 连通性核验）。");
        MailConfigRow row = configs.loadLatest().orElse(null);
        try {
            if (row == null) {
                send(message); // 统一入口：非 dev 未配置显式失败
            } else {
                deliver(row, message);
            }
            audit.write("admin.email-config.tested", "email_config", "test",
                    null, Map.of("ok", true));
            String detail = row == null
                    ? "测试邮件已交由 dev 日志投递器兜底，不代表收件箱送达"
                    : "服务商已受理测试邮件，不代表收件箱送达（当前通道：" + row.providerType() + "）";
            return Map.of("ok", true, "detail", detail);
        } catch (RuntimeException e) {
            Map<String, Object> failure = new LinkedHashMap<>();
            if (e instanceof ApiException api
                    && ApiError.EMAIL_SEND_FAILED.equals(api.code())
                    && api.extraProperties().containsKey("trace_id")) {
                failure.put("stage", api.extraProperties().getOrDefault("stage", "smtp"));
                failure.put("trace_id", api.extraProperties().get("trace_id"));
                failure.put("exception_type", e.getClass().getSimpleName());
            } else {
                failure.put("stage", "smtp");
                failure.put("exception_type", e.getClass().getSimpleName());
            }
            audit.write("admin.email-config.test-failed", "email_config", "test", null, failure);
            throw e;
        }
    }

    private EmailConnection connectionFrom(JsonNode connection) {
        return new EmailConnection(
                connection.path("provider").asString(null),
                connection.path("host").asString(null),
                connection.path("port").asInt(0),
                connection.path("security_mode").asString(null),
                connection.path("username").asString(null));
    }

    /** 兼容 V4 之前仅保存 starttls 布尔值的旧配置行；新保存统一写 security_mode。 */
    private EmailConnection storedConnection(JsonNode connection) {
        String securityMode = connection.path("security_mode").asString(null);
        if (securityMode == null) {
            securityMode = connection.path("starttls").asBoolean(false) ? "starttls" : "none";
        }
        return new EmailConnection(
                connection.path("provider").asString("custom"),
                connection.path("host").asString(""),
                connection.path("port").asInt(25),
                securityMode,
                connection.path("username").asString(""));
    }

    /** 连接字段白名单：凭证及任何未登记嵌套字段均不落库、不回显、不审计。 */
    private Map<String, Object> connectionView(EmailConnection connection) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("provider", connection.provider());
        view.put("host", connection.host());
        view.put("port", connection.port());
        view.put("security_mode", connection.securityMode());
        view.put("username", connection.username());
        return view;
    }

    private void deliver(MailConfigRow row, MailMessage message) {
        String traceId = ShortId.next();
        String host = "";
        int port = 0;
        try {
            JsonNode connection = mapper.readTree(row.connectionJson());
            EmailConnection emailConnection = storedConnection(connection);
            MailConnectionTester.validateConnection(emailConnection);
            host = emailConnection.host();
            port = emailConnection.port();
            Properties props = MailConnectionTester.smtpProperties(emailConnection);
            String credential = cipher.decrypt(row.credentialCipher());
            String username = emailConnection.username();
            String password = credential == null ? "" : credential;
            Session session = Session.getInstance(props, new Authenticator() {
                @Override
                protected PasswordAuthentication getPasswordAuthentication() {
                    return new PasswordAuthentication(username, password);
                }
            });
            MimeMessage mime = new MimeMessage(session);
            InternetAddress from = new InternetAddress(row.fromEmail(), true);
            from.setPersonal(row.fromDisplay(), "UTF-8");
            mime.setFrom(from);
            mime.setRecipients(Message.RecipientType.TO, message.to());
            mime.setSubject(message.subject(), "UTF-8");
            mime.setText(message.body(), "UTF-8");
            Transport.send(mime);
        } catch (Exception e) {
            String stage = MailConnectionTester.stageOf(e);
            boolean retryable = MailConnectionTester.retryable(stage, e);
            String exceptionType = e.getClass().getSimpleName();
            log.warn(
                    "邮件投递失败 trace_id={} stage={} host={} port={} exception={}",
                    traceId,
                    stage,
                    host,
                    port,
                    exceptionType);
            audit.write(
                    "admin.email.delivery-failed",
                    "email_config",
                    "delivery",
                    null,
                    Map.of("stage", stage, "trace_id", traceId, "exception_type", exceptionType));
            throw new ApiException(
                    ApiError.EMAIL_SEND_FAILED,
                    HttpStatus.BAD_GATEWAY,
                    MailConnectionTester.detailOf(stage))
                    .withProperty("stage", stage)
                    .withProperty("retryable", retryable)
                    .withProperty("trace_id", traceId);
        }
    }
}
