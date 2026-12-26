package com.uwork.server.modelgateway.adapter.model;

/** 代码拥有的供应商适配器定义；rerankUrl/decisionUrl 为供应商原生独立端点（可空）。 */
public record ChannelAdapterDefinition(
        String provider,
        String label,
        String baseUrl,
        String protocol,
        int maxRetries,
        int timeoutMs,
        String nativeModelsUrl,
        String rerankUrl,
        String decisionUrl) {

    /** 兼容旧构造：无原生决策端点。 */
    public ChannelAdapterDefinition(
            String provider, String label, String baseUrl, String protocol,
            int maxRetries, int timeoutMs, String nativeModelsUrl, String rerankUrl) {
        this(provider, label, baseUrl, protocol, maxRetries, timeoutMs, nativeModelsUrl, rerankUrl, null);
    }

    /** 兼容旧构造：无原生重排与决策端点。 */
    public ChannelAdapterDefinition(
            String provider, String label, String baseUrl, String protocol,
            int maxRetries, int timeoutMs, String nativeModelsUrl) {
        this(provider, label, baseUrl, protocol, maxRetries, timeoutMs, nativeModelsUrl, null, null);
    }
}
