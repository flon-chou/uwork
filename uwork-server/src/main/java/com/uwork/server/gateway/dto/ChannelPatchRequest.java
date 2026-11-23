package com.uwork.server.gateway.dto;

import com.uwork.server.gateway.CatalogEntry;
import com.uwork.server.gateway.ParamMapping;
import com.uwork.server.gateway.RetryPolicy;
import java.util.List;

/** 渠道局部更新请求（PATCH /api/v1/admin/channels/{id}；§6.9 登记）。null 字段保持原值。 */
public record ChannelPatchRequest(
        String name,
        String provider,
        String base_url,
        String api_key,
        Integer priority,
        Integer weight,
        RetryPolicy retry_policy,
        ParamMapping param_mapping,
        List<CatalogEntry> model_catalog,
        String status) {}
