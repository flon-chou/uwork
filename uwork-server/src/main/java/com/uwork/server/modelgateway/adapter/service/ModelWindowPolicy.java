package com.uwork.server.modelgateway.adapter.service;

/** 平台默认窗口唯一计算规则（software-design §9.4；2026-11-29 裁定）。 */
public final class ModelWindowPolicy {
    public static final int DEFAULT_WINDOW_TOKENS = 200_000;
    public static final double MAX_TRIGGER_RATIO = 0.90;

    private ModelWindowPolicy() {}

    /** context_size 未知或非正数时返回 null，不伪造默认值。 */
    public static Integer defaultWindowTokens(Long contextSize) {
        if (contextSize == null || contextSize <= 0) {
            return null;
        }
        return (int) Math.min(DEFAULT_WINDOW_TOKENS, Math.floor(contextSize * MAX_TRIGGER_RATIO));
    }
}
