package com.uwork.server.modelgateway.relay.service;

import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Anthropic 用量帧累积器（§6.9 2026-11-22）：Anthropic 的用量分布在不同事件——
 * message_start 持 input_tokens（不含 cache_read/cache_creation，二者独立计费），message_delta 持累计
 * output_tokens；非流式完整响应顶层 usage 同名字段。流式 content_block（thinking/redacted_thinking）
 * 与非流式 content 数组中的思考块识别为「输出了思考过程」（reasoning 判定标记 1），供思考模式输出价使用；
 * 最终用量保持 Anthropic 形态（input_tokens/cache_read_input_tokens/cache_creation_input_tokens）
 * 供结算与在途观测共用同一缓存口径。
 */
public final class AnthropicUsageAccumulator {

    private Long input;
    private Long output;
    private Long cacheRead;
    private Long cacheWrite;
    private boolean thinkingOutput;

    /** 流式帧（data 载荷）：按事件类型吸收用量事实；非用量帧忽略。 */
    public void onDataFrame(String dataLine) {
        absorbJson(dataLine);
    }

    /** 非流式完整响应（外壳含 usage）：同样吸收。 */
    public void onCompleteJson(String json) {
        absorbJson(json);
    }

    private void absorbJson(String json) {
        try {
            absorb(new ObjectMapper().readTree(json));
        } catch (Exception ignored) {
            // 非 JSON 或不可解析载荷不贡献用量事实
        }
    }

    private void absorb(JsonNode root) {
        String type = root.path("type").asString("");
        detectThinking(root, type);
        JsonNode usage;
        if ("message_start".equals(type)) {
            usage = root.path("message").path("usage");
        } else {
            // message_delta（顶层 usage）与非流式外壳（顶层 usage）；其余事件无用量
            usage = root.path("usage");
        }
        if (usage.isMissingNode()) {
            return;
        }
        if (usage.has("input_tokens")) {
            input = usage.path("input_tokens").asLong();
            cacheRead = usage.path("cache_read_input_tokens").isNumber()
                    ? usage.path("cache_read_input_tokens").asLong() : null;
            cacheWrite = usage.path("cache_creation_input_tokens").isNumber()
                    ? usage.path("cache_creation_input_tokens").asLong() : null;
        }
        if (usage.has("output_tokens")) {
            output = usage.path("output_tokens").asLong(); // message_delta 累计口径，取最新
        }
    }

    /** 识别 Anthropic 思考输出证据：流式 thinking/redacted_thinking 块与 thinking_delta，非流式 content 思考块。 */
    private void detectThinking(JsonNode root, String type) {
        if ("content_block_start".equals(type)) {
            String blockType = root.path("content_block").path("type").asString("");
            if ("thinking".equals(blockType) || "redacted_thinking".equals(blockType)) {
                thinkingOutput = true;
            }
        } else if ("content_block_delta".equals(type)) {
            if ("thinking_delta".equals(root.path("delta").path("type").asString(""))) {
                thinkingOutput = true;
            }
        }
        if (root.path("content").isArray()) {
            for (JsonNode block : root.path("content")) {
                String blockType = block.path("type").asString("");
                if ("thinking".equals(blockType) || "redacted_thinking".equals(blockType)) {
                    thinkingOutput = true;
                }
            }
        }
        if ("message_start".equals(type)) {
            JsonNode messageContent = root.path("message").path("content");
            if (messageContent.isArray()) {
                for (JsonNode block : messageContent) {
                    String blockType = block.path("type").asString("");
                    if ("thinking".equals(blockType) || "redacted_thinking".equals(blockType)) {
                        thinkingOutput = true;
                    }
                }
            }
        }
    }

    public boolean hasUsage() {
        return input != null || output != null;
    }

    /** 是否已识别到思考输出（持久化为 reasoning_tokens 判定标记）。 */
    public boolean hasThinkingOutput() {
        return thinkingOutput;
    }

    /** 当前累计用量；尚无输入与输出事实时返回 null。 */
    public NormalizedUsage current() {
        if (!hasUsage()) {
            return null;
        }
        return new NormalizedUsage(input, output, cacheRead, cacheWrite, thinkingOutput ? 1L : null,
                input == null ? NormalizedUsage.Precision.UNKNOWN : NormalizedUsage.Precision.MEASURED, "anthropic");
    }
}
