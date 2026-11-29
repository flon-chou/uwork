package com.uwork.server.gateway;

import com.uwork.server.pricing.PricingCalculator;
import com.uwork.server.pricing.dto.DimensionPrices;
import com.uwork.server.pricing.dto.TokenUsage;
import java.math.BigDecimal;
import java.util.List;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** 全链路唯一的用量归一点：按字段形态探测，不按供应商标识（软件设计 §5.4.2 字段面登记）。 */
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
        if (usage.has("input_tokens")) {
            return new NormalizedUsage(first(usage, "input_tokens"), first(usage, "output_tokens"),
                    first(usage, "cache_read_input_tokens"), first(usage, "cache_creation_input_tokens"),
                    first(usage.path("completion_tokens_details"), "reasoning_tokens"),
                    NormalizedUsage.Precision.MEASURED, "anthropic");
        }
        Long input = first(usage, "prompt_tokens");
        if (input == null) {
            return NormalizedUsage.unknown();
        }
        Long cacheRead = first(usage.path("prompt_tokens_details"), "cached_tokens");
        String form = "openai";
        if (cacheRead == null) {
            cacheRead = first(usage, "prompt_cache_hit_tokens");
            form = cacheRead == null ? "openai" : "openai-cache-hit-tokens";
        }
        Long cacheWrite = first(usage, "cache_write_tokens");
        if (cacheWrite == null) {
            cacheWrite = first(usage.path("completion_tokens_details"), "cached_creation_tokens");
        }
        return new NormalizedUsage(input, first(usage, "completion_tokens"), cacheRead, cacheWrite,
                first(usage.path("completion_tokens_details"), "reasoning_tokens"),
                NormalizedUsage.Precision.MEASURED, form);
    }

    /** 按冻结价计价：未 measured 或无价格返回 0（估算走既有路径）。 */
    public BigDecimal credits(NormalizedUsage usage, DimensionPrices prices, boolean cacheInPrompt) {
        if (usage == null || !usage.measured() || prices == null) {
            return BigDecimal.ZERO;
        }
        return PricingCalculator.rawCredits(
                new TokenUsage(usage.input(), usage.output(), usage.cacheRead(), usage.cacheWrite()),
                prices, List.of(), cacheInPrompt);
    }

    public BigDecimal observeCredits(String dataLine, DimensionPrices prices, boolean cacheInPrompt) {
        return credits(normalize(dataLine), prices, cacheInPrompt);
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
}
