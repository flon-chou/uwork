package com.uwork.server.gateway;

import cn.hutool.crypto.digest.DigestUtil;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.DatabindException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * 网关编解码（P-2，DECISION-24 平移旧仓 codec 结构：严格模型身份＋白名单透传＋参数映射数据驱动）。
 * 响应侧 SSE chunk 原样中继（逐帧转发不重编码）。
 */
@Component
public class GatewayCodec {

    private final ObjectMapper strict =
            JsonMapper.builder().configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, true).build();
    private final ObjectMapper lenient = JsonMapper.builder().build();

    /** 严格解码：白名单外顶层字段显式拒绝（§6.5.3-③）。 */
    public GatewayChatRequest decode(byte[] rawBody) {
        tools.jackson.databind.JsonNode root;
        try {
            root = lenient.readTree(rawBody);
        } catch (Exception e) {
            throw new IllegalArgumentException("请求体不是合法 JSON：" + e.getMessage());
        }
        if (root == null || !root.isObject()) {
            throw new IllegalArgumentException("请求体必须是 JSON 对象");
        }
        var knownFields = java.util.Arrays.stream(GatewayChatRequest.class.getRecordComponents())
                .map(java.lang.reflect.RecordComponent::getName)
                .collect(java.util.stream.Collectors.toSet());
        for (String field : root.propertyNames()) {
            if (!knownFields.contains(field)) {
                throw new IllegalArgumentException("请求含未登记顶层字段：" + field);
            }
        }
        try {
            return strict.readValue(rawBody, GatewayChatRequest.class);
        } catch (DatabindException e) {
            throw new IllegalArgumentException("请求含未登记字段或类型非法：" + e.getMessage());
        } catch (Exception e) {
            throw new IllegalArgumentException("请求体不是合法 JSON：" + e.getMessage());
        }
    }

    /** Anthropic 出口严格解码（§6.9 2026-11-22）：拒绝语义与 OpenAI 出口一致。 */
    public AnthropicMessagesRequest decodeAnthropic(byte[] rawBody) {
        try {
            return strict.readValue(rawBody, AnthropicMessagesRequest.class);
        } catch (DatabindException e) {
            throw new IllegalArgumentException("请求含未登记字段或类型非法：" + e.getMessage());
        } catch (Exception e) {
            throw new IllegalArgumentException("请求体不是合法 JSON：" + e.getMessage());
        }
    }

    public byte[] encode(GatewayChatRequest request) {
        return lenient.writeValueAsBytes(request);
    }

    /** 上游请求体：白名单过滤＋模型适配器字段映射＋上游模型名替换。 */
    public byte[] encodeUpstream(
            GatewayChatRequest request, ParamMapping paramMapping, String upstreamModelId) {
        return whitelistEncode(presentFields(request), paramMapping, upstreamModelId);
    }

    /** Anthropic 上游请求体（§6.9 协议字段面）：同一白名单/映射/模型名替换语义。 */
    public byte[] encodeAnthropicUpstream(
            AnthropicMessagesRequest request, ParamMapping paramMapping, String upstreamModelId) {
        Map<String, Object> present = new LinkedHashMap<>();
        if (request.messages() != null) present.put("messages", request.messages());
        if (request.system() != null) present.put("system", request.system());
        if (request.max_tokens() != null) present.put("max_tokens", request.max_tokens());
        if (request.stream() != null) present.put("stream", request.stream());
        if (request.thinking() != null) present.put("thinking", request.thinking());
        if (request.temperature() != null) present.put("temperature", request.temperature());
        if (request.top_p() != null) present.put("top_p", request.top_p());
        return whitelistEncode(present, paramMapping, upstreamModelId);
    }

    /** 白名单编码共用体：present＝显式出现过的字段（null＝未配置不下发，§9.10-①）。 */
    private byte[] whitelistEncode(
            Map<String, Object> present, ParamMapping paramMapping, String upstreamModelId) {
        Set<String> allowed = Set.copyOf(paramMapping.passthroughFields());
        Map<String, String> rename = paramMapping.rename() == null ? Map.of() : paramMapping.rename();
        Map<String, Object> out = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : present.entrySet()) {
            if (!allowed.contains(entry.getKey())) {
                throw new IllegalArgumentException(
                        "字段未在该渠道登记（待渠道验证后放开）：" + entry.getKey());
            }
            String target = rename.getOrDefault(entry.getKey(), entry.getKey());
            out.put(target, entry.getValue());
        }
        out.put("model", upstreamModelId);
        return lenient.writeValueAsBytes(out);
    }

    /** 仅保留显式出现过的顶层字段（null＝未配置不下发，§9.10-①）。 */
    private Map<String, Object> presentFields(GatewayChatRequest request) {
        Map<String, Object> fields = new LinkedHashMap<>();
        if (request.messages() != null) fields.put("messages", request.messages());
        if (request.stream() != null) fields.put("stream", request.stream());
        if (request.stream_options() != null) fields.put("stream_options", request.stream_options());
        if (request.temperature() != null) fields.put("temperature", request.temperature());
        if (request.top_p() != null) fields.put("top_p", request.top_p());
        if (request.max_tokens() != null) fields.put("max_tokens", request.max_tokens());
        if (request.stop() != null) fields.put("stop", request.stop());
        if (request.presence_penalty() != null) fields.put("presence_penalty", request.presence_penalty());
        if (request.frequency_penalty() != null) fields.put("frequency_penalty", request.frequency_penalty());
        if (request.user() != null) fields.put("user", request.user());
        if (request.n() != null) fields.put("n", request.n());
        if (request.seed() != null) fields.put("seed", request.seed());
        if (request.response_format() != null) fields.put("response_format", request.response_format());
        if (request.tools() != null) fields.put("tools", request.tools());
        if (request.tool_choice() != null) fields.put("tool_choice", request.tool_choice());
        if (request.logprobs() != null) fields.put("logprobs", request.logprobs());
        if (request.top_logprobs() != null) fields.put("top_logprobs", request.top_logprobs());
        if (request.reasoning_effort() != null) fields.put("reasoning_effort", request.reasoning_effort());
        if (request.enable_thinking() != null) fields.put("enable_thinking", request.enable_thinking());
        if (request.thinking_enable() != null) fields.put("thinking_enable", request.thinking_enable());
        if (request.thinking_budget() != null) fields.put("thinking_budget", request.thinking_budget());
        if (request.thinking_token_budget() != null) {
            fields.put("thinking_token_budget", request.thinking_token_budget());
        }
        if (request.thinking_display() != null) fields.put("thinking_display", request.thinking_display());
        if (request.bidirectional() != null) fields.put("bidirectional", request.bidirectional());
        if (request.think() != null) fields.put("think", request.think());
        if (request.reasoning() != null) fields.put("reasoning", request.reasoning());
        return fields;
    }

    public static String digestOf(byte[] rawBody) {
        return DigestUtil.sha256Hex(rawBody);
    }

}
