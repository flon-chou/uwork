package com.uwork.server.mail;

/** SMTP 连接参数；不包含凭证，凭证仅通过独立入参传递。 */
public record EmailConnection(String provider, String host, int port, String securityMode, String username) {}
