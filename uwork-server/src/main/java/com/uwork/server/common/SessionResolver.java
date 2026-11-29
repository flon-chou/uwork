package com.uwork.server.common;

/**
 * 登录态解析接口（Bearer access 解析；包结构整改 T2 倒置）：其余上下文只依赖本接口与
 * {@link SessionPrincipal}，实现（验签＋会话行复查）留在 identity 内，消 auth↔audit 包级环。
 */
public interface SessionResolver {

    /** 解析 Authorization 头；失败一律 401 AUTH_INVALID_CREDENTIALS 语义（与登录态一致）。 */
    SessionPrincipal resolve(String authorizationHeader);
}
