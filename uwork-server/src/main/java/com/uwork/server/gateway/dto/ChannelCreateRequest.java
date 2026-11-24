package com.uwork.server.gateway.dto;

import com.uwork.server.gateway.CatalogEntry;
import com.uwork.server.gateway.ParamMapping;
import com.uwork.server.gateway.RetryPolicy;
import jakarta.validation.constraints.NotBlank;
import java.util.List;

/** 渠道创建请求（POST /api/v1/admin/channels；§6.9 登记）。api_key 仅写入、永不回显。 */
public record ChannelCreateRequest(
        @NotBlank String name,
        @NotBlank String provider,
        @NotBlank String base_url,
        @NotBlank String api_key,
        Integer priority,
        Integer weight,
        RetryPolicy retry_policy,
        ParamMapping param_mapping,
        List<CatalogEntry> model_catalog,
        String status) {}
