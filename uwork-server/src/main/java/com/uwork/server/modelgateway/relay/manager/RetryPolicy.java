package com.uwork.server.modelgateway.relay.manager;

/** 模型适配器默认重试与超时约束。 */
public final class RetryPolicy {

    public static final int DEFAULT_MAX_RETRIES = 1;
    public static final int DEFAULT_TIMEOUT_MS = 120_000;

    private RetryPolicy() {}
}
