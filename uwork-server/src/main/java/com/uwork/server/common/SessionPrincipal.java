package com.uwork.server.common;

import com.uwork.server.identity.account.service.SessionService;

/**
 * 登录态主体（Bearer access 解析结果；设备位与会话域取自会话行，§2.7.1 桌面会话必填口径）。
 * 会话域 channel（软件设计 §7.10）：user=公共登录方式签发，admin=运营登录端点签发；
 * 管理端接口仅接受 admin 域。会话域常量随主体放 common（原先挂在 auth.SessionService，
 * 主体入 common 后不能反向依赖业务包）。
 */
public record SessionPrincipal(
        String accountId,
        String authSessionId,
        String channel,
        String deviceId,
        int policyVersion) {

    /** 公共会话域：公共登录方式与注册签发（管理端接口不接受）。 */
    public static final String CHANNEL_USER = "user";

    /** 运营会话域：运营登录端点签发（管理端接口唯一接受的域）。 */
    public static final String CHANNEL_ADMIN = "admin";

    /** 既有四参构造（非会话行来源的构造点沿用）：域缺省 user——缺省永不取得管理端访问权。 */
    public SessionPrincipal(String accountId, String authSessionId, String deviceId, int policyVersion) {
        this(accountId, authSessionId, CHANNEL_USER, deviceId, policyVersion);
    }
}
