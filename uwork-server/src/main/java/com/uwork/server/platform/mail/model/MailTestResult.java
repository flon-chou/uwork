package com.uwork.server.platform.mail.model;

import com.fasterxml.jackson.annotation.JsonProperty;

/** 分阶段连接测试结果；成功只表示服务商受理连接，不表示收件箱送达。 */
public record MailTestResult(
        boolean ok,
        String stage,
        @JsonProperty("latency_ms") long latencyMs,
        @JsonProperty("trace_id") String traceId,
        boolean retryable,
        String detail) {}
