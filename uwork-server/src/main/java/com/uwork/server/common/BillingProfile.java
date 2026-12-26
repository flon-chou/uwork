package com.uwork.server.common;

/** 计价形态：决定适用价格维度与就绪判定；随价格版本持久化。 */
public enum BillingProfile {
    CHAT_TOKEN("chat_token"),
    EMBEDDING_INPUT("embedding_input"),
    RERANK_INPUT("rerank_input"),
    DECISION_INPUT("decision_input"),
    UNKNOWN("unknown");

    private final String code;

    BillingProfile(String code) {
        this.code = code;
    }

    public String code() {
        return code;
    }

    public static BillingProfile ofCode(String code) {
        if (code == null) return null;
        return switch (code.trim().toLowerCase()) {
            case "chat_token" -> CHAT_TOKEN;
            case "embedding_input" -> EMBEDDING_INPUT;
            case "rerank_input" -> RERANK_INPUT;
            case "decision_input" -> DECISION_INPUT;
            case "unknown" -> UNKNOWN;
            default -> null;
        };
    }

    /** 只按输入计价（向量/重排/决策）：仅 input_uncached 适用，其余三维不适用。 */
    public boolean inputOnly() {
        return this == EMBEDDING_INPUT || this == RERANK_INPUT || this == DECISION_INPUT;
    }

    /** 该维度对该计价形态是否适用（unknown 不计入就绪，不得视为完整）。 */
    public boolean appliesTo(String dimension) {
        return switch (this) {
            case CHAT_TOKEN -> true;
            case EMBEDDING_INPUT, RERANK_INPUT, DECISION_INPUT -> "input_uncached".equals(dimension);
            case UNKNOWN -> false;
        };
    }
}
