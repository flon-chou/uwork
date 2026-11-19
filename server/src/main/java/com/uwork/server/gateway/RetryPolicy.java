package com.uwork.server.gateway;

import java.util.Map;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/** 渠道重试策略（business_model_channel.retry_policy：{"max_retries": N, "timeout_ms": N}）。 */
@Component
public class RetryPolicy {

    private final ObjectMapper mapper;

    public RetryPolicy(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    /** 同渠道最大尝试次数（不含首次；缺省 1）。 */
    public int maxRetries(String retryPolicyJson) {
        try {
            Map<String, Object> policy = mapper.readValue(retryPolicyJson, Map.class);
            Object value = policy.get("max_retries");
            if (value instanceof Number number) {
                return Math.max(0, number.intValue());
            }
        } catch (Exception e) {
            // 解析失败回落缺省
        }
        return 1;
    }
}
