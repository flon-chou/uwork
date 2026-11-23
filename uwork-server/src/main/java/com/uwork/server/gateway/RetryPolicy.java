package com.uwork.server.gateway;

import com.fasterxml.jackson.annotation.JsonProperty;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/**
 * 渠道重试策略（business_model_channel.retry_policy：{"max_retries": N, "timeout_ms": N}）。
 * max_retries 由网关实时消费；timeout_ms 的请求超时消费由 Task 8 接入。
 */
@JsonDeserialize(using = RetryPolicy.Deserializer.class)
public record RetryPolicy(
        @JsonProperty("max_retries") int maxRetries,
        @JsonProperty("timeout_ms") int timeoutMs) {

    public static final int DEFAULT_MAX_RETRIES = 1;
    public static final int DEFAULT_TIMEOUT_MS = 120000;

    private static final ObjectMapper MAPPER = new ObjectMapper();

    /** 同渠道最大重试次数（不含首次）；缺省 1，负值按既有运行时语义收敛为 0。 */
    public static int maxRetries(String retryPolicyJson) {
        return Math.max(0, ChannelJson.readRetryPolicy(retryPolicyJson, MAPPER).maxRetries());
    }

    /** 严格解码并补缺省值；未知策略字段显式拒绝，防止出现有写无读字段。 */
    public static final class Deserializer extends StdDeserializer<RetryPolicy> {

        public Deserializer() {
            super(RetryPolicy.class);
        }

        @Override
        public RetryPolicy deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            ChannelJson.validateRetryPolicy(node);
            return new RetryPolicy(
                    node.path("max_retries").isMissingNode()
                            ? DEFAULT_MAX_RETRIES
                            : node.path("max_retries").intValue(),
                    node.path("timeout_ms").isMissingNode()
                            ? DEFAULT_TIMEOUT_MS
                            : node.path("timeout_ms").intValue());
        }
    }
}
