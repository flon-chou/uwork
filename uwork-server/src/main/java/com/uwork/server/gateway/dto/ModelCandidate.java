package com.uwork.server.gateway.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** 上游模型同步候选；只暴露模型标识与是否已添加，不携带渠道凭据。 */
public record ModelCandidate(
        @JsonProperty("upstream_model_id") String upstreamModelId,
        @JsonProperty("already_added") boolean alreadyAdded) {}
