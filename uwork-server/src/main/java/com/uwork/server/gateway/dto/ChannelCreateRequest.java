package com.uwork.server.gateway.dto;

import tools.jackson.databind.JsonNode;
import jakarta.validation.constraints.NotBlank;

/** 渠道创建请求（POST /api/v1/admin/channels；§6.9 登记）。api_key 仅写入、永不回显。 */
public record ChannelCreateRequest(
        @NotBlank String name,
        @NotBlank String provider,
        @NotBlank String base_url,
        @NotBlank String api_key,
        Integer priority,
        Integer weight,
        JsonNode retry_policy,
        JsonNode param_mapping,
        JsonNode model_catalog,
        String status) {}
