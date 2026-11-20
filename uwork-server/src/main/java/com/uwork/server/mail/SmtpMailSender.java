package com.uwork.server.mail;

import jakarta.mail.internet.MimeMessage;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Component;

/**
 * SMTP 邮件实现（P-5；软件设计 §7.13：连接参数由部署配置注入，
 * 凭证信封加密与界面配置属管理面，阶段 3 收口）。默认关闭，
 * uwork.mail.provider=smtp 时装配。
 */
@Component
@ConditionalOnProperty(name = "uwork.mail.provider", havingValue = "smtp")
public class SmtpMailSender implements MailSender {

    private final JavaMailSender mailSender;
    private final String fromDisplay;
    private final String fromDomain;

    public SmtpMailSender(
            JavaMailSender mailSender,
            @Value("${uwork.mail.from-display:UWork}") String fromDisplay,
            @Value("${uwork.mail.from-domain:}") String fromDomain) {
        this.mailSender = mailSender;
        this.fromDisplay = fromDisplay;
        this.fromDomain = fromDomain;
    }

    @Override
    public void send(MailMessage message) {
        try {
            MimeMessage mime = mailSender.createMimeMessage();
            mime.setFrom(fromDomain.isBlank() ? fromDisplay : fromDisplay + " <" + "noreply@" + fromDomain + ">");
            mime.setRecipients(
                    MimeMessage.RecipientType.TO, message.to());
            mime.setSubject(message.subject(), "UTF-8");
            mime.setText(message.body(), "UTF-8");
            mailSender.send(mime);
        } catch (Exception e) {
            throw new IllegalStateException("邮件投递失败：" + e.getMessage(), e);
        }
    }
}
