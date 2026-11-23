package com.uwork.server.gateway;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/**
 * 渠道重试策略（business_model_channel.retry_policy：{"max_retries": N, "timeout_ms": N}）。
 * 字段缺省在创建时补齐；PATCH 中 null 表示省略并从库中原 JSON 保留。
 * max_retries 与 timeout_ms 均由网关实时消费，不开放未实现的退避、抖动或重试码字段。
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonDeserialize(using = RetryPolicy.Deserializer.class)
public record RetryPolicy(
        @JsonProperty("max_retries") Integer maxRetries,
        @JsonProperty("timeout_ms") Integer timeoutMs) {

    public static final int DEFAULT_MAX_RETRIES = 1;
    public static final int MIN_TIMEOUT_MS = 1000;
    public static final int MAX_TIMEOUT_MS = 120000;
    public static final int DEFAULT_TIMEOUT_MS = MAX_TIMEOUT_MS;

    private static final ObjectMapper MAPPER = new ObjectMapper();

    /** 创建请求补齐缺省字段；局部更新不得调用此方法覆盖库中已省略字段。 */
    public RetryPolicy withDefaults() {
        return new RetryPolicy(
                maxRetries == null ? DEFAULT_MAX_RETRIES : maxRetries,
                timeoutMs == null ? DEFAULT_TIMEOUT_MS : timeoutMs);
    }

    /** 同渠道最大重试次数（不含首次）；缺省 1，负值按既有运行时语义收敛为 0。 */
    public static int maxRetries(String retryPolicyJson) {
        return Math.max(0, ChannelJson.readRetryPolicy(retryPolicyJson, MAPPER).maxRetries());
    }

    /** 渠道请求超时（毫秒）：缺省 120000，历史越界值收敛到已登记的 1000..120000。 */
    public static int timeoutMs(String retryPolicyJson) {
        int configured = ChannelJson.readRetryPolicy(retryPolicyJson, MAPPER).timeoutMs();
        return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, configured));
    }

    /** 严格解码并保留字段缺省状态；未知策略字段显式拒绝，防止出现有写无读字段。 */
    public static final class Deserializer extends StdDeserializer<RetryPolicy> {

        public Deserializer() {
            super(RetryPolicy.class);
        }

        @Override
        public RetryPolicy deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            ChannelJson.validateRetryPolicyInput(node);
            JsonNode maxRetries = node.path("max_retries");
            JsonNode timeoutMs = node.path("timeout_ms");
            return new RetryPolicy(
                    maxRetries.isMissingNode() || maxRetries.isNull()
                            ? null
                            : maxRetries.intValue(),
                    timeoutMs.isMissingNode() || timeoutMs.isNull()
                            ? null
                            : timeoutMs.intValue());
        }
    }
}
