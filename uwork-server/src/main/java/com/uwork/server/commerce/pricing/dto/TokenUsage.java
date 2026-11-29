package com.uwork.server.commerce.pricing.dto;

/** 单次模型调用的 token 用量（缓存维度 null＝未提供，计价按 0 处理；未知用量不进入计价，见 §5.5.2-3）。 */
public record TokenUsage(Long inputTokens, Long outputTokens, Long cacheReadTokens, Long cacheWriteTokens) {

    public long input() {
        return inputTokens == null ? 0L : inputTokens;
    }

    public long output() {
        return outputTokens == null ? 0L : outputTokens;
    }

    public long cacheRead() {
        return cacheReadTokens == null ? 0L : cacheReadTokens;
    }

    public long cacheWrite() {
        return cacheWriteTokens == null ? 0L : cacheWriteTokens;
    }
}
