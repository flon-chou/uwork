package com.uwork.server.identity.device.dto;

/** 网关令牌签发请求（POST /api/v1/gateway-tokens；为当前账号的指定设备签发）。 */
public record GatewayTokenIssueRequest(String device_id) {}
