package com.uwork.server.auth.dto;

import com.uwork.server.auth.SessionService;

/**
 * 登录态主体（Bearer access 解析结果；设备位与会话域取自会话行，§2.7.1 桌面会话必填口径）。
 * 会话域 channel（软件设计 §7.10）：user=公共登录方式签发，admin=运营登录端点签发；
 * 管理端接口仅接受 admin 域。
 */
public record SessionPrincipal(
        String accountId,
        String authSessionId,
        String channel,
        String deviceId,
        int policyVersion) {

    /** 既有四参构造（非会话行来源的构造点沿用）：域缺省 user——缺省永不取得管理端访问权。 */
    public SessionPrincipal(String accountId, String authSessionId, String deviceId, int policyVersion) {
        this(accountId, authSessionId, SessionService.CHANNEL_USER, deviceId, policyVersion);
    }
}
