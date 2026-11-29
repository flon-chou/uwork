package com.uwork.server.modelgateway.relay.model;

/** business_byok_call_record 调用行领域模型（包结构整改 T5：原 ByokCallRepository 内嵌 Call）。 */
public record ByokCallDO(
        String replyId, String accountId, String deviceId, String requestId, String digest,
        String protocol, String upstreamHost, String modelId, boolean stream) {}
