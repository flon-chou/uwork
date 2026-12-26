package com.uwork.server.modelgateway.relay.model;

import tools.jackson.databind.JsonNode;

/** 网关统一决策出口请求 DTO（§6.5.8）：白名单 model/state/questions 与可选 Base64 图片。 */
public record GatewayDecisionRequest(String model, JsonNode payload) {}
