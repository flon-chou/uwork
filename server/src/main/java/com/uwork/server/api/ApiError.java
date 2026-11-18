package com.uwork.server.api;

/** 错误码常量登记处（唯一登记点；新增须先登记软件设计正文再实现，出处注明章节）。 */
public final class ApiError {

    public static final String INTERNAL_ERROR = "INTERNAL_ERROR"; // 软件设计 §7.8（阶段 0 既有）
    public static final String AUTH_METHOD_DISABLED = "AUTH_METHOD_DISABLED"; // §7.8
    public static final String REGISTRATION_CLOSED = "REGISTRATION_CLOSED"; // §7.8
    public static final String REGISTRATION_DOMAIN_BLOCKED = "REGISTRATION_DOMAIN_BLOCKED"; // §7.8
    public static final String ACCOUNT_EMAIL_TAKEN = "ACCOUNT_EMAIL_TAKEN"; // §7.8
    public static final String VERIFICATION_CODE_INVALID = "VERIFICATION_CODE_INVALID"; // §7.8（2026-11-18 审核轮）
    public static final String VERIFICATION_CODE_RATE_LIMITED = "VERIFICATION_CODE_RATE_LIMITED"; // §7.8（2026-11-18 审核轮）
    public static final String WEAK_PASSWORD = "WEAK_PASSWORD"; // §7.8（2026-11-18 审核轮）
    public static final String AUTH_INVALID_CREDENTIALS = "AUTH_INVALID_CREDENTIALS"; // §7.8（2026-11-18 审核轮）
    public static final String AUTH_LOCKED = "AUTH_LOCKED"; // §7.8（2026-11-18 审核轮）
    public static final String AUTH_RESET_TOKEN_INVALID = "AUTH_RESET_TOKEN_INVALID"; // §7.8（2026-11-18 审核轮）
    public static final String EMAIL_SEND_FAILED = "EMAIL_SEND_FAILED"; // §7.13

    private ApiError() {}
}
