package com.uwork.server.gateway;

/** 模型适配器默认重试与超时约束。 */
public final class RetryPolicy {

    public static final int DEFAULT_MAX_RETRIES = 1;
    public static final int MIN_TIMEOUT_MS = 1000;
    public static final int MAX_TIMEOUT_MS = 120000;
    public static final int DEFAULT_TIMEOUT_MS = MAX_TIMEOUT_MS;

    private RetryPolicy() {}
}
