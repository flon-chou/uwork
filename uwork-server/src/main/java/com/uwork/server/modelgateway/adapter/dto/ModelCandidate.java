package com.uwork.server.modelgateway.adapter.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * 上游模型同步候选；暴露上游模型标识与目录状态，不携带渠道凭据。
 *
 * <p>平台模型 ID 由上游模型 ID 派生（「供应商标识/上游模型 ID」），候选与目录条目一一对应，
 * 「已添加」即目录中已有同一上游模型 ID 的条目。
 */
public record ModelCandidate(
        @JsonProperty("upstream_model_id") String upstreamModelId,
        @JsonProperty("already_added") boolean alreadyAdded,
        tools.jackson.databind.JsonNode capabilities,
        tools.jackson.databind.JsonNode context_window,
        tools.jackson.databind.JsonNode max_output_tokens) {}
