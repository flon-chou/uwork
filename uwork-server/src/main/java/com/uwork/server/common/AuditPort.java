package com.uwork.server.common;

import java.time.Instant;
import java.util.Map;

/**
 * 审计端口（包结构整改 T3 倒置）：业务上下文写审计事件与登录尝试计数只依赖本接口，
 * 实现＝platform/audit 的审计服务（platform→identity 单向保留，消 identity↔platform 包级环）。
 */
public interface AuditPort {

    /** 审计动作名：公共登录。 */
    String AUDIT_LOGIN = "auth.login";

    /** 审计动作名：运营登录。 */
    String AUDIT_ADMIN_LOGIN = "auth.admin_login";

    /** 追加成功审计事件（actor=账号）。 */
    void append(String action, String accountId, String ip, Map<String, Object> detail);

    /** 追加拒绝审计事件（actor=账号）。 */
    void appendDenied(String action, String accountId, String ip, Map<String, Object> detail);

    /** 账号在 since 之后的登录拒绝计数（登录限流）。 */
    int countLoginDeniedSince(String accountId, Instant since);

    /** 来源 IP 在 since 之后对指定动作的尝试计数（入口限流）。 */
    int countLoginAttemptsFromIp(String auditAction, Instant since, String ip);

    /** operator 审计写入（操作人取上下文；非 HTTP 管理面直调如实记 system，不冒认 operator）。 */
    void write(
            String action, String subjectType, String subjectId,
            Map<String, Object> before, Map<String, Object> after);

    /** 非 operator 访问被拒的留痕（独立提交，越权发生即记录）。 */
    void deniedAccess(String accountId, String path);

    /** operator 操作被拒的留痕（独立提交，业务事务回滚不影响）。 */
    void denied(String action, String subjectType, String subjectId, Map<String, Object> detail);
}
