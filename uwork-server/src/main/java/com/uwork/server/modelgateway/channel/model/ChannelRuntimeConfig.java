package com.uwork.server.modelgateway.channel.model;

/** 渠道运行配置，由适配器解析，不落管理端可编辑字段。 */
public record ChannelRuntimeConfig(
        String baseUrl, String protocol, int maxRetries, int timeoutMs, String rerankUrl, String decisionUrl) {

    /** 兼容旧调用：无决策调用地址（决策调用会显式 GATEWAY_CHANNEL_UNAVAILABLE）。 */
    public ChannelRuntimeConfig(String baseUrl, String protocol, int maxRetries, int timeoutMs, String rerankUrl) {
        this(baseUrl, protocol, maxRetries, timeoutMs, rerankUrl, null);
    }

    /** 兼容旧调用：无重排与决策目标地址。 */
    public ChannelRuntimeConfig(String baseUrl, String protocol, int maxRetries, int timeoutMs) {
        this(baseUrl, protocol, maxRetries, timeoutMs, null, null);
    }
}
