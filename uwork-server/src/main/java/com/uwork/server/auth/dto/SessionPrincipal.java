package com.uwork.server.auth.dto;

/** 登录态主体（Bearer access 解析结果；设备位取自会话行，§2.7.1 桌面会话必填口径）。 */
public record SessionPrincipal(
        String accountId, String authSessionId, String deviceId, int policyVersion) {}
