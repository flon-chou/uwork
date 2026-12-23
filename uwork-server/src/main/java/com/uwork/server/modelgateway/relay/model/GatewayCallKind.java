package com.uwork.server.modelgateway.relay.model;

/** 网关出口调用类型（§6.5.6/§6.5.7）：决定尝试环发送方式与用量口径。 */
public enum GatewayCallKind { CHAT, EMBEDDING, RERANK }
