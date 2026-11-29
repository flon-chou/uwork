package com.uwork.server.modelgateway.adapter.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** 模型默认体验请求，只受理上架、思考档与可选显示名覆盖。 */
public record ModelDefaultsRequest(
        @JsonProperty("is_available") Boolean isAvailable,
        @JsonProperty("default_level") String defaultLevel,
        @JsonProperty("display_name") String displayName,
        boolean displayNamePresent) {}
