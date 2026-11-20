package com.uwork.server.gateway.dto;

import tools.jackson.databind.JsonNode;
import java.time.Instant;

/** 渠道视图（api_key 永不回显——只回「已配置」＋更新时间；软件设计 §6.9）。 */
public record ChannelResponse(
        String id,
        String name,
        String provider,
        String base_url,
        int priority,
        int weight,
        JsonNode retry_policy,
        JsonNode param_mapping,
        JsonNode model_catalog,
        String status,
        boolean api_key_configured,
        Instant updated_at) {}
