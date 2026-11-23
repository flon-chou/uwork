package com.uwork.server.mail;

import com.uwork.server.shared.ShortId;
import jakarta.mail.Authenticator;
import jakarta.mail.MessagingException;
import jakarta.mail.PasswordAuthentication;
import jakarta.mail.Session;
import jakarta.mail.Transport;
import java.net.ConnectException;
import java.net.UnknownHostException;
import java.util.Properties;
import javax.net.ssl.SSLException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/** 显式建立 SMTP 认证会话并返回脱敏阶段诊断，不发送业务邮件。 */
@Component
public class MailConnectionTester {

    private static final Logger log = LoggerFactory.getLogger(MailConnectionTester.class);

    public MailTestResult testConnection(EmailConnection connection, String credential) {
        validate(connection, credential);
        long startedAt = System.nanoTime();
        String traceId = ShortId.next();
        String stage = "smtp";
        try {
            Properties properties = smtpProperties(connection);
            Session session = Session.getInstance(properties, new Authenticator() {
                @Override
                protected PasswordAuthentication getPasswordAuthentication() {
                    return new PasswordAuthentication(connection.username(), credential);
                }
            });
            Transport transport = session.getTransport("smtp");
            try {
                transport.connect(connection.host(), connection.port(), connection.username(), credential);
                if (!transport.isConnected()) {
                    throw new MessagingException("SMTP 会话未建立");
                }
                if (!advertisesAuth(transport)) {
                    throw new jakarta.mail.AuthenticationFailedException("SMTP 服务商未提供认证能力");
                }
                return new MailTestResult(
                        true,
                        "smtp",
                        elapsedMs(startedAt),
                        traceId,
                        false,
                        "服务商已受理连接请求，不代表收件箱送达");
            } finally {
                closeQuietly(transport);
            }
        } catch (Exception e) {
            stage = stageOf(e);
            boolean retryable = retryable(stage, e);
            log.warn(
                    "邮件连接测试失败 trace_id={} stage={} host={} port={} exception={}",
                    traceId,
                    stage,
                    connection.host(),
                    connection.port(),
                    e.getClass().getSimpleName());
            return new MailTestResult(
                    false,
                    stage,
                    elapsedMs(startedAt),
                    traceId,
                    retryable,
                    detailOf(stage));
        }
    }

    private static void validate(EmailConnection connection, String credential) {
        validateConnection(connection);
        if (credential == null || credential.isBlank()) {
            throw new IllegalArgumentException("credential 必填");
        }
    }

    /** 保存与连接测试共用同一组非密钥连接约束。 */
    static void validateConnection(EmailConnection connection) {
        if (connection == null) {
            throw new IllegalArgumentException("connection 必填");
        }
        if (!java.util.Set.of("qq", "163", "outlook", "custom").contains(connection.provider())) {
            throw new IllegalArgumentException("provider 仅允许 qq/163/outlook/custom");
        }
        if (connection.host() == null
                || connection.host().isBlank()
                || connection.host().length() > 253
                || connection.host().chars().anyMatch(Character::isWhitespace)
                || connection.host().chars().anyMatch(Character::isISOControl)) {
            throw new IllegalArgumentException("host 必须是合法 SMTP 主机名");
        }
        if (connection.port() < 1 || connection.port() > 65_535) {
            throw new IllegalArgumentException("port 必须在 1-65535 之间");
        }
        if (!java.util.Set.of("starttls", "ssl", "none").contains(connection.securityMode())) {
            throw new IllegalArgumentException("security_mode 仅允许 starttls/ssl/none");
        }
        if ("none".equals(connection.securityMode()) && !"custom".equals(connection.provider())) {
            throw new IllegalArgumentException("none 仅允许自定义服务商并需显式风险确认");
        }
        if ((connection.port() == 465 && !"ssl".equals(connection.securityMode()))
                || (connection.port() == 587 && !"starttls".equals(connection.securityMode()))) {
            throw new IllegalArgumentException("security_mode 与标准 SMTP 端口不匹配");
        }
        if (connection.username() == null
                || connection.username().isBlank()
                || connection.username().chars().anyMatch(Character::isISOControl)) {
            throw new IllegalArgumentException("username 必填且不能包含控制字符");
        }
    }

    /** 连接测试与实际发送共用显式认证与加密设置。 */
    static Properties smtpProperties(EmailConnection connection) {
        Properties properties = new Properties();
        properties.put("mail.smtp.host", connection.host());
        properties.put("mail.smtp.port", String.valueOf(connection.port()));
        properties.put("mail.smtp.auth", "true");
        properties.put("mail.smtp.connectiontimeout", "5000");
        properties.put("mail.smtp.timeout", "10000");
        properties.put("mail.smtp.writetimeout", "10000");
        if ("starttls".equals(connection.securityMode())) {
            properties.put("mail.smtp.starttls.enable", "true");
            properties.put("mail.smtp.starttls.required", "true");
            properties.put("mail.smtp.starttls.checkserveridentity", "true");
        } else if ("ssl".equals(connection.securityMode())) {
            properties.put("mail.smtp.ssl.enable", "true");
            properties.put("mail.smtp.ssl.checkserveridentity", "true");
        } else {
            properties.put("mail.smtp.starttls.enable", "false");
            properties.put("mail.smtp.ssl.enable", "false");
        }
        return properties;
    }

    private boolean advertisesAuth(Transport transport) {
        // Jakarta Mail 的 Transport 未暴露扩展能力查询；Angus 实现提供公开 supportsExtension 方法。
        try {
            Object supported =
                    transport.getClass().getMethod("supportsExtension", String.class).invoke(transport, "AUTH");
            return supported instanceof Boolean value && value;
        } catch (ReflectiveOperationException e) {
            return false;
        }
    }

    static String stageOf(Throwable error) {
        Throwable current = error;
        while (current != null) {
            if (current instanceof UnknownHostException) {
                return "dns";
            }
            if (current instanceof ConnectException) {
                return "tcp";
            }
            if (current instanceof SSLException) {
                return "tls";
            }
            if (current instanceof jakarta.mail.AuthenticationFailedException) {
                return "auth";
            }
            if (current instanceof jakarta.mail.SendFailedException) {
                return "smtp";
            }
            current = current.getCause();
        }
        return "smtp";
    }

    static boolean retryable(String stage, Throwable error) {
        return switch (stage) {
            case "dns", "tcp", "tls" -> !hasCause(error, java.security.cert.CertificateException.class);
            case "smtp" -> false;
            default -> false;
        };
    }

    private static boolean hasCause(Throwable error, Class<? extends Throwable> type) {
        Throwable current = error;
        while (current != null) {
            if (type.isInstance(current)) {
                return true;
            }
            current = current.getCause();
        }
        return false;
    }

    static String detailOf(String stage) {
        return switch (stage) {
            case "dns" -> "DNS 解析失败，请检查 SMTP 主机名";
            case "tcp" -> "TCP 连接失败，请检查端口与网络连通性";
            case "tls" -> "TLS 握手失败，请检查加密模式与证书";
            case "auth" -> "认证失败，请检查用户名、凭证及服务商 SMTP 认证设置";
            default -> "SMTP 会话建立失败";
        };
    }

    private long elapsedMs(long startedAt) {
        return Math.max(0, (System.nanoTime() - startedAt) / 1_000_000);
    }

    private void closeQuietly(Transport transport) {
        try {
            transport.close();
        } catch (MessagingException ignored) {
            // 关闭失败不改变已完成的阶段诊断，也不记录可能含敏感信息的异常消息。
        }
    }
}
