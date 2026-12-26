package com.uwork.server.common;

/** 模型用途：由模型描述解析得出，不从 capabilities 推导；unknown 一律 fail-closed。 */
public enum ModelPurpose {
    CHAT,
    EMBEDDING,
    RERANK,
    DECISION,
    UNKNOWN;

    public String code() {
        return name().toLowerCase();
    }

    /** 未知取值返回 null（由调用方按 fail-closed 处理）。 */
    public static ModelPurpose ofCode(String code) {
        if (code == null) return null;
        return switch (code.trim().toLowerCase()) {
            case "chat" -> CHAT;
            case "embedding" -> EMBEDDING;
            case "rerank" -> RERANK;
            case "decision" -> DECISION;
            case "unknown" -> UNKNOWN;
            default -> null;
        };
    }
}
