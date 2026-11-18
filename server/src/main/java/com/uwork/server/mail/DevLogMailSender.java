package com.uwork.server.mail;

import java.util.ArrayDeque;
import java.util.Deque;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Primary;
import org.springframework.stereotype.Component;

/**
 * 开发/集成测试邮件实现（P-5：验证码写日志与内存信箱供测试取码；
 * Task 9 落 SmtpMailSender 后经 @Primary 优先级让位生产实现）。
 */
@Component
@Primary
public class DevLogMailSender implements MailSender {

    private static final Logger log = LoggerFactory.getLogger(DevLogMailSender.class);

    private final Deque<MailMessage> inbox = new ArrayDeque<>();

    @Override
    public void send(MailMessage message) {
        log.info("[dev-mail] to={} subject={} body={}", message.to(), message.subject(), message.body());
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

    public void clear() {
        synchronized (inbox) {
            inbox.clear();
        }
    }
}
