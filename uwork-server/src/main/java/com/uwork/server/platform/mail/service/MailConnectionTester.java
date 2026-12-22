package com.uwork.server.platform.mail.service;

import com.uwork.server.platform.mail.manager.EmailConnection;
import com.uwork.server.platform.mail.model.MailTestResult;
import com.uwork.server.common.TraceContext;
import jakarta.mail.Authenticator;
import jakarta.mail.MessagingException;
import jakarta.mail.PasswordAuthentication;
import jakarta.mail.Session;
import jakarta.mail.Transport;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.Locale;
import java.util.Properties;
import java.util.Set;
import javax.net.ssl.SSLException;
import org.eclipse.angus.mail.smtp.SMTPTransport;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/** 显式建立 SMTP 认证会话并返回脱敏阶段诊断，不发送业务邮件。 */
@Component
public class MailConnectionTester {

    private static final Logger log = LoggerFactory.getLogger(MailConnectionTester.class);
    private static final Set<String> PROVIDERS = Set.of("qq", "163", "outlook", "custom");
    private static final Set<String> SECURITY_MODES = Set.of("starttls", "ssl", "none");

    public MailTestResult testConnection(EmailConnection connection, String credential) {
        validate(connection, credential);
        long startedAt = System.nanoTime();
        String traceId = TraceContext.current();
        String stage = "smtp";
        try {
            Session session = smtpSession(connection, credential);
            SMTPTransport transport = openAuthenticatedTransport(session, connection, credential);
            try {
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
                    sanitizeHostForLog(connection.host()),
                    connection.port(),
                    e.getClass().getSimpleName());
            return new MailTestResult(
                    false,
                    stage,
                    elapsedMs(startedAt),
                    traceId,
                    retryable,
                    detailOf(stage, e));
        }
    }

    static void validate(EmailConnection connection, String credential) {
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
        String provider = connection.provider();
        if (provider == null || !PROVIDERS.contains(provider)) {
            throw new IllegalArgumentException("provider 仅允许 qq/163/outlook/custom");
        }
        if (!isValidSmtpHost(connection.host())) {
            throw new IllegalArgumentException("host 必须是合法 SMTP 主机名或 IPv4 地址");
        }
        if (connection.port() < 1 || connection.port() > 65_535) {
            throw new IllegalArgumentException("port 必须在 1-65535 之间");
        }
        String securityMode = connection.securityMode();
        if (securityMode == null || !SECURITY_MODES.contains(securityMode)) {
            throw new IllegalArgumentException("security_mode 仅允许 starttls/ssl/none");
        }
        if ("none".equals(securityMode) && !"custom".equals(provider)) {
            throw new IllegalArgumentException("none 仅允许自定义服务商并需显式风险确认");
        }
        if ((connection.port() == 465 && !"ssl".equals(securityMode))
                || (connection.port() == 587 && !"starttls".equals(securityMode))) {
            throw new IllegalArgumentException("security_mode 与标准 SMTP 端口不匹配");
        }
        if (connection.username() == null
                || connection.username().isBlank()
                || connection.username().chars().anyMatch(Character::isISOControl)) {
            throw new IllegalArgumentException("username 必填且不能包含控制字符");
        }
    }

    /** 仅接受 DNS 主机名或点分十进制 IPv4；拒绝 URL、端口、邮箱及任意凭证片段。 */
    static boolean isValidSmtpHost(String host) {
        if (host == null || host.isBlank() || host.length() > 253) {
            return false;
        }
        if (!host.matches("[A-Za-z0-9.-]+")) {
            return false;
        }
        String dnsName = host.endsWith(".") ? host.substring(0, host.length() - 1) : host;
        if (dnsName.isEmpty()) {
            return false;
        }
        String[] labels = dnsName.split("\\.", -1);
        boolean numeric = true;
        for (String label : labels) {
            if (label.isEmpty()
                    || label.length() > 63
                    || !label.matches("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")) {
                return false;
            }
            numeric &= label.chars().allMatch(Character::isDigit);
        }
        return !numeric || isValidIpv4(labels);
    }

    private static boolean isValidIpv4(String[] labels) {
        if (labels.length != 4) {
            return false;
        }
        for (String label : labels) {
            try {
                if (Integer.parseInt(label) > 255) {
                    return false;
                }
            } catch (NumberFormatException e) {
                return false;
            }
        }
        return true;
    }

    /** 日志防御性兜底：即使未来调用方绕过校验，也不输出可疑主机片段。 */
    static String sanitizeHostForLog(String host) {
        return isValidSmtpHost(host) ? host : "[invalid]";
    }

    /** 连接测试与实际发送共用显式认证与加密设置。 */
    Properties smtpProperties(EmailConnection connection) {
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
            // Angus 的 STARTTLS 与隐式 TLS 统一读取 mail.smtp.ssl.checkserveridentity。
            properties.put("mail.smtp.ssl.checkserveridentity", "true");
        } else if ("ssl".equals(connection.securityMode())) {
            properties.put("mail.smtp.ssl.enable", "true");
            properties.put("mail.smtp.ssl.checkserveridentity", "true");
        } else {
            properties.put("mail.smtp.starttls.enable", "false");
            properties.put("mail.smtp.ssl.enable", "false");
        }
        return properties;
    }

    Session smtpSession(EmailConnection connection, String credential) {
        return Session.getInstance(smtpProperties(connection), new Authenticator() {
            @Override
            protected PasswordAuthentication getPasswordAuthentication() {
                return new PasswordAuthentication(connection.username(), credential);
            }
        });
    }

    /** 使用 Angus 官方公开 API 强制连接已认证且服务商明确广告 AUTH 能力。 */
    static SMTPTransport openAuthenticatedTransport(
            Session session, EmailConnection connection, String credential) throws MessagingException {
        Transport transport = session.getTransport("smtp");
        if (!(transport instanceof SMTPTransport smtpTransport)) {
            closeQuietly(transport);
            throw new MessagingException("SMTP 传输实现不兼容");
        }
        try {
            smtpTransport.connect(connection.host(), connection.port(), connection.username(), credential);
            if (!smtpTransport.isConnected()) {
                throw new MessagingException("SMTP 会话未建立");
            }
            if (!smtpTransport.supportsExtension("AUTH")) {
                throw new jakarta.mail.AuthenticationFailedException("SMTP 服务商未提供认证能力");
            }
            return smtpTransport;
        } catch (MessagingException | RuntimeException e) {
            closeQuietly(smtpTransport);
            throw e;
        }
    }

    static String stageOf(Throwable error) {
        Throwable current = error;
        while (current != null) {
            if (current instanceof UnknownHostException) {
                return "dns";
            }
            if (current instanceof ConnectException || current instanceof SocketTimeoutException) {
                return "tcp";
            }
            if (current instanceof SSLException) {
                return "tls";
            }
            if (current instanceof jakarta.mail.AuthenticationFailedException) {
                return "auth";
            }
            if (current instanceof MessagingException messaging && isStartTlsUnavailable(messaging)) {
                return "tls";
            }
            if (current instanceof jakarta.mail.SendFailedException) {
                return "smtp";
            }
            Throwable cause = current.getCause();
            current = cause != null
                    ? cause
                    : (current instanceof MessagingException messaging ? messaging.getNextException() : null);
        }
        return "smtp";
    }

    private static boolean isStartTlsUnavailable(MessagingException error) {
        if (error.getMessage() == null) {
            return false;
        }
        String message = error.getMessage().toLowerCase(Locale.ROOT);
        return message.contains("starttls")
                && (message.contains("not supported")
                        || message.contains("does not support")
                        || message.contains("required but"));
    }

    static boolean retryable(String stage, Throwable error) {
        return switch (stage) {
            case "dns", "tcp" -> true;
            case "tls" -> !hasCause(error, java.security.cert.CertificateException.class)
                    && !hasCause(
                            error,
                            MessagingException.class,
                            cause -> isStartTlsUnavailable((MessagingException) cause));
            default -> false;
        };
    }

    private static boolean hasCause(Throwable error, Class<? extends Throwable> type) {
        Throwable current = error;
        while (current != null) {
            if (type.isInstance(current)) {
                return true;
            }
            Throwable cause = current.getCause();
            current = cause != null
                    ? cause
                    : (current instanceof MessagingException messaging ? messaging.getNextException() : null);
        }
        return false;
    }

    private static boolean hasCause(
            Throwable error,
            Class<? extends Throwable> type,
            java.util.function.Predicate<Throwable> matcher) {
        Throwable current = error;
        while (current != null) {
            if (type.isInstance(current) && matcher.test(current)) {
                return true;
            }
            Throwable cause = current.getCause();
            current = cause != null
                    ? cause
                    : (current instanceof MessagingException messaging ? messaging.getNextException() : null);
        }
        return false;
    }

    static String detailOf(String stage, Throwable error) {
        if (error != null && hasCause(error, jakarta.mail.SendFailedException.class)) {
            return "SMTP 发送失败，请检查发件人、收件人或服务商策略";
        }
        return switch (stage) {
            case "dns" -> "DNS 解析失败，请检查 SMTP 主机名";
            case "tcp" -> "TCP 连接失败或超时，请检查端口与网络连通性";
            case "tls" -> "TLS 协商失败，请检查加密模式、STARTTLS 支持与证书";
            case "auth" -> "认证失败，请检查用户名、凭证及服务商 SMTP 认证设置";
            case "config" -> "邮件配置不完整或非法，请检查连接参数后重新保存";
            default -> "SMTP 会话建立失败";
        };
    }

    private long elapsedMs(long startedAt) {
        return Math.max(0, (System.nanoTime() - startedAt) / 1_000_000);
    }

    static void closeQuietly(Transport transport) {
        try {
            transport.close();
        } catch (MessagingException ignored) {
            // 关闭失败不改变已完成的阶段诊断，也不记录可能含敏感信息的异常消息。
        }
    }
}
