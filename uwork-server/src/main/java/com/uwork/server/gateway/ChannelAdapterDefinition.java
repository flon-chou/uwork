package com.uwork.server.gateway;

/** 代码拥有的供应商适配器定义。 */
public record ChannelAdapterDefinition(
        String provider,
        String label,
        String baseUrl,
        String protocol,
        int maxRetries,
        int timeoutMs,
        ParamMapping paramMapping,
        String thinking) {}
