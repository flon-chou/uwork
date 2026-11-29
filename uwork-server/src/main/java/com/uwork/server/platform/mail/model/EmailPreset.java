package com.uwork.server.platform.mail.model;

import com.fasterxml.jackson.annotation.JsonProperty;

/** 服务商非密钥预设；custom 不提供默认主机、端口或安全模式。 */
public record EmailPreset(
        String provider,
        String label,
        String host,
        Integer port,
        @JsonProperty("security_mode") String securityMode) {}
