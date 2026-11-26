package com.uwork.server.gateway.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.math.BigDecimal;

/** 模型默认体验请求，只受理三个业务字段。 */
public record ModelDefaultsRequest(
        @JsonProperty("is_available") Boolean isAvailable,
        @JsonProperty("default_level") String defaultLevel,
        @JsonProperty("default_window_ratio") BigDecimal defaultWindowRatio) {}
