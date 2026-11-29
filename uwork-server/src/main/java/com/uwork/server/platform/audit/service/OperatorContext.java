package com.uwork.server.platform.audit.service;

/** 管理端请求上下文：拦截器写入当前 operator 账号 ID，admin 服务审计读取（请求线程内有效）。 */
public final class OperatorContext {

    private static final ThreadLocal<String> OPERATOR = new ThreadLocal<>();

    private OperatorContext() {}

    public static void setOperator(String operatorAccountId) {
        OPERATOR.set(operatorAccountId);
    }

    /** 当前 operator 账号 ID；非管理端上下文调用为编程错误。 */
    public static String operatorId() {
        String id = OPERATOR.get();
        if (id == null) {
            throw new IllegalStateException("非管理端请求上下文，无 operator 身份可记");
        }
        return id;
    }

    public static String operatorIdOrNull() {
        return OPERATOR.get();
    }

    public static void clear() {
        OPERATOR.remove();
    }
}
