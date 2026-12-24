package com.uwork.server.modelgateway.channel.model;

/** 渠道运行配置，由适配器解析，不落管理端可编辑字段。 */
public record ChannelRuntimeConfig(
        String baseUrl, String protocol, int maxRetries, int timeoutMs, String rerankUrl) {

    /** 兼容旧调用：无重排目标地址（重排调用会显式 GATEWAY_CHANNEL_UNAVAILABLE）。 */
    public ChannelRuntimeConfig(String baseUrl, String protocol, int maxRetries, int timeoutMs) {
        this(baseUrl, protocol, maxRetries, timeoutMs, null);
    }
}
