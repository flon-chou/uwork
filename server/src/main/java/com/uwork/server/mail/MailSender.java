package com.uwork.server.mail;

/** 邮件发送统一管道（软件设计 §7.13：全部邮件类事件走此单管道，不另建第二通道）。 */
public interface MailSender {

    void send(MailMessage message);
}
