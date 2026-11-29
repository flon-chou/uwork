package com.uwork.server.modelgateway.relay.model;

/** 一次网关调用的访问日志载荷（软件设计 §6.9）：只有标识与计量，不含正文。 */
public record GatewayCallLog(
        String request_id,
        String reply_id,
        String model_id,
        String channel_id,
        String protocol,
        boolean stream,
        int attempts,
        String outcome,
        Integer http_status,
        Long ttfb_ms,
        long total_ms,
        Long input_tokens,
        Long output_tokens,
        Long cache_read_tokens,
        Long cache_write_tokens,
        String precision) {}
