package com.uwork.server.mail;

/** 邮件消息（统一管道唯一载体，软件设计 §7.13）。 */
public record MailMessage(String to, String subject, String body) {}
