package com.uwork.server.platform.mail.manager;

import com.uwork.server.platform.mail.model.MailMessage;
import com.uwork.server.platform.mail.service.MailConfigService;
import java.util.ArrayDeque;
import java.util.Deque;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * 开发/集成测试邮件实现（P-5：验证码写日志与内存信箱供测试取码；
 * 生产投递由 MailConfigService 读 system_email_config 配置行执行，本类仅作 dev 兜底）。
 */
@Component
@Profile({"default", "dev", "test"})
public class DevLogMailSender implements MailSender {

    private static final Logger log = LoggerFactory.getLogger(DevLogMailSender.class);

    private final Deque<MailMessage> inbox = new ArrayDeque<>();

    @Override
    public void send(MailMessage message) {
        // dev 日志脱敏（P-3 明文不落日志闭环；整改 F-14）：正文 URL query 值（token 等）打码；
        // 内存信箱保留原文供测试取证，不改真实投递通道
        String masked = message.body() == null ? null
                : message.body().replaceAll("(?i)(token|code|secret|password)=[^&\\s]+", "$1=***");
        log.info("[dev-mail] to={} subject={} body={}", message.to(), message.subject(), masked);
        synchronized (inbox) {
            inbox.addLast(message);
        }
    }

    /** 测试取码口：最近一封邮件正文。 */
    public String lastBody() {
        synchronized (inbox) {
            MailMessage last = inbox.peekLast();
            return last == null ? "" : last.body();
        }
    }

    /** 测试取证口：全部邮件正文快照（邀请逐个发信/催缴计数等断言用，阶段 4 T04 增）。 */
    public java.util.List<String> bodies() {
        synchronized (inbox) {
            return inbox.stream().map(MailMessage::body).toList();
        }
    }

    public void clear() {
        synchronized (inbox) {
            inbox.clear();
        }
    }
}
