package com.uwork.server.mail;

import java.util.ArrayDeque;
import java.util.Deque;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * 开发/集成测试邮件实现（P-5：验证码写日志与内存信箱供测试取码；
 * 生产 profile 须配 SmtpMailSender（uwork.mail.provider=smtp），否则缺 bean 快速失败）。
 */
@Component
@Profile({"default", "dev", "test"})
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
