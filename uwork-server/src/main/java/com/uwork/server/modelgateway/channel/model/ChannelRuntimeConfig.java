package com.uwork.server.modelgateway.channel.model;

import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;

/** 渠道运行配置，由适配器解析，不落管理端可编辑字段。 */
public record ChannelRuntimeConfig(
        String baseUrl, String protocol, int maxRetries, int timeoutMs) {}
