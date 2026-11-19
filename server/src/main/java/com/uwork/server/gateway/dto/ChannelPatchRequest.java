package com.uwork.server.gateway.dto;

import tools.jackson.databind.JsonNode;

/** 渠道局部更新请求（PATCH /api/v1/admin/channels/{id}；§6.9 登记）。null 字段保持原值。 */
public record ChannelPatchRequest(
        String name,
        String provider,
        String base_url,
        String api_key,
        Integer priority,
        Integer weight,
        JsonNode retry_policy,
        JsonNode param_mapping,
        JsonNode model_catalog,
        String status) {}
