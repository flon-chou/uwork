package com.uwork.server.gateway.dto;

import tools.jackson.databind.JsonNode;
import java.math.BigDecimal;

/** 覆盖层发布请求（PUT /api/v1/admin/model-overlays/{model_id}；§9.2 四类覆盖字段）。 */
public record OverlayUpsertRequest(
        Boolean is_available,
        String display_group,
        Integer sort_order,
        String default_level,
        BigDecimal default_window_ratio,
        JsonNode level_map,
        Boolean thinking_ineffective_risk) {}
