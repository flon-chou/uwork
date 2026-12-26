package com.uwork.server.modelgateway.relay.service;

import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * 全链路唯一的用量归一点：按字段形态探测，不按供应商标识（软件设计 §5.4.2 字段面登记）。
 * 只做识别与形态转换，不计价、不落库。
 */
@Component
public class UsageNormalizer {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    /** 接受完整响应帧（含 choices 外壳）或裸 usage 对象；不可解析返回 UNKNOWN。 */
    public NormalizedUsage normalize(String json) {
        if (json == null) {
            return NormalizedUsage.unknown();
        }
        try {
            JsonNode root = MAPPER.readTree(json);
            JsonNode usage = root.path("usage");
            return normalize(usage.isMissingNode() ? root : usage);
        } catch (Exception e) {
            return NormalizedUsage.unknown();
        }
    }

    public NormalizedUsage normalize(JsonNode usage) {
        if (usage == null || !usage.isObject()) {
            return NormalizedUsage.unknown();
        }
        // 输入可识别才算实测（§5.4.2「精度」行）：字段在场但不是数值同样记 unknown
        Long anthropicInput = first(usage, "input_tokens");
        if (anthropicInput != null) {
            Long reasoning = first(usage, "reasoning_tokens");
            if (reasoning == null) {
                reasoning = first(usage.path("completion_tokens_details"), "reasoning_tokens");
            }
            Long anthropicCacheWrite = first(usage, "cache_creation_input_tokens");
            if (anthropicCacheWrite == null) {
                anthropicCacheWrite = sum(usage.path("cache_creation"),
                        "ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens");
            }
            return new NormalizedUsage(anthropicInput, first(usage, "output_tokens"),
                    first(usage, "cache_read_input_tokens"), anthropicCacheWrite,
                    reasoning, NormalizedUsage.Precision.MEASURED, "anthropic");
        }
        Long input = first(usage, "prompt_tokens");
        if (input == null) {
            return NormalizedUsage.unknown();
        }
        JsonNode promptDetails = usage.path("prompt_tokens_details");
        Long cacheRead = first(promptDetails, "cached_tokens");
        String form = "openai";
        if (cacheRead == null) {
            cacheRead = first(usage, "prompt_cache_hit_tokens");
            form = cacheRead == null ? "openai" : "openai-cache-hit-tokens";
        }
        // 百炼显式缓存创建量在 prompt_tokens_details.cache_write_tokens / cache_creation_input_tokens，
        // 按 TTL 明细字段之和兜底（平台单档口径，取价由原价层负责）
        Long cacheWrite = first(usage, "cache_write_tokens");
        if (cacheWrite == null) {
            cacheWrite = first(promptDetails, "cache_write_tokens", "cache_creation_input_tokens");
        }
        if (cacheWrite == null) {
            cacheWrite = sum(promptDetails.path("cache_creation"),
                    "ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens");
        }
        if (cacheWrite == null) {
            cacheWrite = first(usage.path("completion_tokens_details"), "cached_creation_tokens");
        }
        return new NormalizedUsage(input, first(usage, "completion_tokens"), cacheRead, cacheWrite,
                first(usage.path("completion_tokens_details"), "reasoning_tokens"),
                NormalizedUsage.Precision.MEASURED, form);
    }

    /**
     * 嵌入用量归一（§6.5.6）：嵌入只有输入用量——输入取 prompt_tokens（缺则 total_tokens），
     * 无输出、无缓存读/写、无思考，四零值明确记 0（不冒充未知）；无可用输入记 UNKNOWN。
     */
    public NormalizedUsage normalizeEmbedding(String json) {
        if (json == null) {
            return NormalizedUsage.unknown();
        }
        try {
            JsonNode root = MAPPER.readTree(json);
            JsonNode usage = root.path("usage");
            return normalizeEmbedding(usage.isMissingNode() ? root : usage);
        } catch (Exception e) {
            return NormalizedUsage.unknown();
        }
    }

    public NormalizedUsage normalizeEmbedding(JsonNode usage) {
        if (usage == null || !usage.isObject()) {
            return NormalizedUsage.unknown();
        }
        Long input = first(usage, "prompt_tokens");
        if (input == null) {
            input = first(usage, "total_tokens");
        }
        if (input == null) {
            return NormalizedUsage.unknown();
        }
        return new NormalizedUsage(input, 0L, 0L, 0L, 0L,
                NormalizedUsage.Precision.MEASURED, "embedding");
    }

    /**
     * 重排用量归一（§6.5.7）：重排只有输入用量——输入取 prompt_tokens（缺则 total_tokens），
     * 输出/缓存读/缓存写/思考明确记 0；无可用输入记 UNKNOWN。
     */
    public NormalizedUsage normalizeRerank(String json) {
        if (json == null) {
            return NormalizedUsage.unknown();
        }
        try {
            JsonNode root = MAPPER.readTree(json);
            JsonNode usage = root.path("usage");
            return normalizeRerank(usage.isMissingNode() ? root : usage);
        } catch (Exception e) {
            return NormalizedUsage.unknown();
        }
    }

    public NormalizedUsage normalizeRerank(JsonNode usage) {
        if (usage == null || !usage.isObject()) {
            return NormalizedUsage.unknown();
        }
        Long input = first(usage, "prompt_tokens");
        if (input == null) {
            input = first(usage, "total_tokens");
        }
        if (input == null) {
            return NormalizedUsage.unknown();
        }
        return new NormalizedUsage(input, 0L, 0L, 0L, 0L,
                NormalizedUsage.Precision.MEASURED, "rerank");
    }

    /**
     * 决策用量归一（§6.5.8）：认 input_tokens（缺则 prompt_tokens、缺则 total_tokens），
     * 输出/缓存读/缓存写/思考明确记 0；无可用输入记 UNKNOWN（不当 0）。
     */
    public NormalizedUsage normalizeDecision(String json) {
        if (json == null) {
            return NormalizedUsage.unknown();
        }
        try {
            JsonNode root = MAPPER.readTree(json);
            JsonNode usage = root.path("usage");
            return normalizeDecision(usage.isMissingNode() ? root : usage);
        } catch (Exception e) {
            return NormalizedUsage.unknown();
        }
    }

    public NormalizedUsage normalizeDecision(JsonNode usage) {
        if (usage == null || !usage.isObject()) {
            return NormalizedUsage.unknown();
        }
        Long input = first(usage, "input_tokens");
        if (input == null) {
            input = first(usage, "prompt_tokens");
        }
        if (input == null) {
            input = first(usage, "total_tokens");
        }
        if (input == null) {
            return NormalizedUsage.unknown();
        }
        return new NormalizedUsage(input, 0L, 0L, 0L, 0L,
                NormalizedUsage.Precision.MEASURED, "decision");
    }

    /** Anthropic 形态用量 JSON（final_usage_json 落库用）：保留 input_tokens 不含缓存的形态与思考判定标记。 */
    public static String toAnthropicJson(NormalizedUsage usage) {
        ObjectNode node = MAPPER.createObjectNode();
        if (usage.input() != null) {
            node.put("input_tokens", usage.input());
        }
        if (usage.output() != null) {
            node.put("output_tokens", usage.output());
        }
        if (usage.cacheRead() != null) {
            node.put("cache_read_input_tokens", usage.cacheRead());
        }
        if (usage.cacheWrite() != null) {
            node.put("cache_creation_input_tokens", usage.cacheWrite());
        }
        if (usage.reasoning() != null) {
            node.put("reasoning_tokens", usage.reasoning());
        }
        return node.toString();
    }

    /** 转回 OpenAI 形态，供 final_usage_json 与旧消费者使用（只写已知键）。 */
    public static String toOpenAiJson(NormalizedUsage usage) {
        ObjectNode node = MAPPER.createObjectNode();
        if (usage.input() != null) {
            node.put("prompt_tokens", usage.input());
        }
        if (usage.output() != null) {
            node.put("completion_tokens", usage.output());
        }
        if (usage.cacheRead() != null) {
            node.putObject("prompt_tokens_details").put("cached_tokens", usage.cacheRead());
        }
        if (usage.cacheWrite() != null) {
            node.put("cache_write_tokens", usage.cacheWrite());
        }
        return node.toString();
    }

    private static Long first(JsonNode node, String... keys) {
        if (node == null) {
            return null;
        }
        for (String key : keys) {
            JsonNode value = node.path(key);
            if (value.isNumber()) {
                return value.asLong();
            }
        }
        return null;
    }

    private static Long sum(JsonNode node, String... keys) {
        if (node == null || !node.isObject()) {
            return null;
        }
        Long total = null;
        for (String key : keys) {
            JsonNode value = node.path(key);
            if (value.isNumber()) {
                total = (total == null ? 0L : total) + value.asLong();
            }
        }
        return total;
    }
}
