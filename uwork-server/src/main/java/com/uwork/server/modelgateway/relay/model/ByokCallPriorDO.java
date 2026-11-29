package com.uwork.server.modelgateway.relay.model;

/** business_byok_call_record 重放校验行（request_id 幂等回读；包结构整改 T5：原内嵌 Prior）。 */
public record ByokCallPriorDO(String digest, String accountId, String replyId) {}
