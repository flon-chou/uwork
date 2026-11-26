package com.uwork.server.gateway;

/** 渠道运行配置，由适配器解析，不落管理端可编辑字段。 */
public record ChannelRuntimeConfig(
        String baseUrl, String protocol, int maxRetries, int timeoutMs, ParamMapping paramMapping) {}
