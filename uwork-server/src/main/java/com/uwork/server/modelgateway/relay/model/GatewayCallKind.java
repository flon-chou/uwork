package com.uwork.server.modelgateway.relay.model;

/** 网关调用类型：尝试环按调用类型选择上游发送端点与用量归一/结算来源。 */
public enum GatewayCallKind {
    CHAT,
    EMBEDDING,
    RERANK,
    DECISION
}
