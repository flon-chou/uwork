package com.uwork.server.modelgateway.adapter.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/** 上游模型同步候选；暴露模型标识、平台映射与目录状态，不携带渠道凭据。 */
public record ModelCandidate(
        @JsonProperty("upstream_model_id") String upstreamModelId,
        @JsonProperty("already_added") boolean alreadyAdded,
        @JsonProperty("model_ids") List<String> modelIds) {}
