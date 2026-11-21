package com.uwork.server.gateway;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Anthropic 用量帧累积器（§6.9 2026-11-22）：Anthropic 的用量分布在不同事件——
 * message_start 持 input_tokens（含 cache_read/cache_creation），message_delta 持累计
 * output_tokens；非流式完整响应顶层 usage 同名字段。本类在帧边界累积并归一为计量域
 * OpenAI 形态（prompt_tokens/completion_tokens/prompt_tokens_details.cached_tokens/
 * cache_write_tokens），供守卫在途观测与最终结算零改动复用（§5.5.2-3/4）。
 */
public final class AnthropicUsageAccumulator {

    private Long input;
    private Long output;
    private Long cacheRead;
    private Long cacheWrite;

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

    public boolean hasUsage() {
        return input != null || output != null;
    }

    /**
     * 归一为计量域 OpenAI 形态 usage JSON（裸 usage 对象——MeteringEndpoint 上游语义
     * 直接是 usage 对象时同样支持）；无任何用量事实返回 null（＝unknown 不当 0）。
     * 缺失维度不写字段（§5.5.2-3「不当 0」）：计量端以 prompt_tokens 在场判定整行实测，
     * 单维缺失（如畸形流缺 message_start 的 input）整行按 unknown 记账。
     */
    public String normalizedUsageJson(ObjectMapper mapper) {
        if (!hasUsage()) {
            return null;
        }
        ObjectNode usage = mapper.createObjectNode();
        if (input != null) {
            usage.put("prompt_tokens", input);
        }
        if (output != null) {
            usage.put("completion_tokens", output);
        }
        if (cacheRead != null) {
            usage.putObject("prompt_tokens_details").put("cached_tokens", cacheRead);
        }
        if (cacheWrite != null) {
            usage.put("cache_write_tokens", cacheWrite);
        }
        return mapper.writeValueAsString(usage);
    }
}
