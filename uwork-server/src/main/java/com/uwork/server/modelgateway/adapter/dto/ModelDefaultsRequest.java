package com.uwork.server.modelgateway.adapter.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** 模型默认体验请求，只受理两个业务字段（default_window_ratio 已删除，携带即 400）。 */
public record ModelDefaultsRequest(
        @JsonProperty("is_available") Boolean isAvailable,
        @JsonProperty("default_level") String defaultLevel) {}
