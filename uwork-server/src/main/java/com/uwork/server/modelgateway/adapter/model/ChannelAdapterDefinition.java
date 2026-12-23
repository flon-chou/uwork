package com.uwork.server.modelgateway.adapter.model;

/** 代码拥有的供应商适配器定义。rerankUrl/rerankProtocol 为 null 表示不支持重排调用。 */
public record ChannelAdapterDefinition(
        String provider,
        String label,
        String baseUrl,
        String protocol,
        int maxRetries,
        int timeoutMs,
        String nativeModelsUrl,
        String rerankUrl,
        String rerankProtocol) {}
