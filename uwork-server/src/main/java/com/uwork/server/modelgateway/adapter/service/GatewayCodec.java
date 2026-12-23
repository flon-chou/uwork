package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.modelgateway.relay.model.AnthropicMessagesRequest;
import com.uwork.server.modelgateway.relay.model.GatewayChatRequest;
import com.uwork.server.modelgateway.relay.model.GatewayEmbeddingsRequest;
import com.uwork.server.modelgateway.relay.model.GatewayRerankRequest;
import cn.hutool.crypto.digest.DigestUtil;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.DatabindException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * 网关编解码：严格解码＋上游编码。白名单即入口 DTO 字段面（GatewayChatRequest、
 * AnthropicMessagesRequest 的全部字段，中继链路重设计 2026-11-29）——不再维护逐渠道透传
 * 列表与字段改名，各渠道已验证字段以 PoC-1 金样本请求测试登记。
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

    private static final Set<String> EMBEDDING_FIELDS =
            Set.of("model", "input", "encoding_format", "dimensions");

    /** 统一嵌入出口严格解码（§6.5.6）：白名单外字段与形状非法均显式拒绝。 */
    public GatewayEmbeddingsRequest decodeEmbeddings(byte[] rawBody) {
        tools.jackson.databind.JsonNode root;
        try {
            root = lenient.readTree(rawBody);
        } catch (Exception e) {
            throw new IllegalArgumentException("请求体不是合法 JSON：" + e.getMessage());
        }
        if (root == null || !root.isObject()) {
            throw new IllegalArgumentException("请求体必须是 JSON 对象");
        }
        for (String field : root.propertyNames()) {
            if (!EMBEDDING_FIELDS.contains(field)) {
                throw new IllegalArgumentException("请求含未登记顶层字段：" + field);
            }
        }
        tools.jackson.databind.JsonNode model = root.get("model");
        if (model == null || !model.isTextual() || model.asText().isBlank()) {
            throw new IllegalArgumentException("model 必须是非空字符串");
        }
        return new GatewayEmbeddingsRequest(
                model.asText(),
                parseEmbeddingInput(root.get("input")),
                parseEncodingFormat(root.get("encoding_format")),
                parseDimensions(root.get("dimensions")));
    }

    /** input 为非空字符串或非空字符串数组（§6.5.6）。 */
    private static Object parseEmbeddingInput(tools.jackson.databind.JsonNode node) {
        if (node != null && node.isTextual() && !node.asText().isBlank()) {
            return node.asText();
        }
        if (node != null && node.isArray() && !node.isEmpty()) {
            List<String> values = new ArrayList<>();
            for (tools.jackson.databind.JsonNode item : node) {
                if (!item.isTextual() || item.asText().isBlank()) {
                    throw new IllegalArgumentException("input 必须是非空字符串或非空字符串数组");
                }
                values.add(item.asText());
            }
            return List.copyOf(values);
        }
        throw new IllegalArgumentException("input 必须是非空字符串或非空字符串数组");
    }

    private static String parseEncodingFormat(tools.jackson.databind.JsonNode node) {
        if (node == null || node.isNull()) {
            return null;
        }
        if (!node.isTextual() || !("float".equals(node.asText()) || "base64".equals(node.asText()))) {
            throw new IllegalArgumentException("encoding_format 仅允许 float/base64");
        }
        return node.asText();
    }

    private static Integer parseDimensions(tools.jackson.databind.JsonNode node) {
        if (node == null || node.isNull()) {
            return null;
        }
        if (!node.isIntegralNumber() || !node.canConvertToInt() || node.asInt() <= 0) {
            throw new IllegalArgumentException("dimensions 必须是正整数");
        }
        return node.asInt();
    }

    public byte[] encode(GatewayChatRequest request) {
        return lenient.writeValueAsBytes(request);
    }

    /** 上游请求体：DTO 已登记字段（非 null）＋上游模型名替换；白名单即 DTO 字段面。 */
    public byte[] encodeUpstream(GatewayChatRequest request, String upstreamModelId) {
        Map<String, Object> out = new LinkedHashMap<>(presentFields(request));
        out.put("model", upstreamModelId);
        return lenient.writeValueAsBytes(out);
    }

    /** Anthropic 上游请求体：同一语义。 */
    public byte[] encodeAnthropicUpstream(AnthropicMessagesRequest request, String upstreamModelId) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (request.messages() != null) out.put("messages", request.messages());
        if (request.system() != null) out.put("system", request.system());
        if (request.max_tokens() != null) out.put("max_tokens", request.max_tokens());
        if (request.stream() != null) out.put("stream", request.stream());
        if (request.thinking() != null) out.put("thinking", request.thinking());
        if (request.output_config() != null) out.put("output_config", request.output_config());
        if (request.temperature() != null) out.put("temperature", request.temperature());
        if (request.top_p() != null) out.put("top_p", request.top_p());
        out.put("model", upstreamModelId);
        return lenient.writeValueAsBytes(out);
    }

    /** 嵌入上游请求体：DTO 已登记字段（非 null）＋上游模型名替换；白名单即 DTO 字段面。 */
    public byte[] encodeEmbeddingsUpstream(GatewayEmbeddingsRequest request, String upstreamModelId) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("input", request.input());
        if (request.encoding_format() != null) {
            out.put("encoding_format", request.encoding_format());
        }
        if (request.dimensions() != null) {
            out.put("dimensions", request.dimensions());
        }
        out.put("model", upstreamModelId);
        return lenient.writeValueAsBytes(out);
    }

    private static final Set<String> RERANK_FIELDS = Set.of("model", "query", "documents", "top_n");

    /** 统一重排出口严格解码（§6.5.7）：白名单外字段与形状非法均显式拒绝。 */
    public GatewayRerankRequest decodeRerank(byte[] rawBody) {
        tools.jackson.databind.JsonNode root;
        try {
            root = lenient.readTree(rawBody);
        } catch (Exception e) {
            throw new IllegalArgumentException("请求体不是合法 JSON：" + e.getMessage());
        }
        if (root == null || !root.isObject()) {
            throw new IllegalArgumentException("请求体必须是 JSON 对象");
        }
        for (String field : root.propertyNames()) {
            if (!RERANK_FIELDS.contains(field)) {
                throw new IllegalArgumentException("请求含未登记顶层字段：" + field);
            }
        }
        tools.jackson.databind.JsonNode model = root.get("model");
        if (model == null || !model.isTextual() || model.asText().isBlank()) {
            throw new IllegalArgumentException("model 必须是非空字符串");
        }
        tools.jackson.databind.JsonNode query = root.get("query");
        if (query == null || !query.isTextual() || query.asText().isBlank()) {
            throw new IllegalArgumentException("query 必须是非空字符串");
        }
        tools.jackson.databind.JsonNode documents = root.get("documents");
        if (documents == null || !documents.isArray() || documents.isEmpty()) {
            throw new IllegalArgumentException("documents 必须是非空字符串数组");
        }
        List<String> values = new ArrayList<>();
        for (tools.jackson.databind.JsonNode item : documents) {
            if (!item.isTextual() || item.asText().isBlank()) {
                throw new IllegalArgumentException("documents 必须是非空字符串数组");
            }
            values.add(item.asText());
        }
        Integer topN = parseTopN(root.get("top_n"), values.size());
        return new GatewayRerankRequest(model.asText(), query.asText(), List.copyOf(values), topN);
    }

    private static Integer parseTopN(tools.jackson.databind.JsonNode node, int documentCount) {
        if (node == null || node.isNull()) {
            return null;
        }
        if (!node.isIntegralNumber() || !node.canConvertToInt()
                || node.asInt() <= 0 || node.asInt() > documentCount) {
            throw new IllegalArgumentException("top_n 必须是正整数且不超过 documents 数量");
        }
        return node.asInt();
    }

    /** 重排上游请求体：dashscope 原生 {model,input:{query,documents},parameters:{top_n}}；openai 扁平体。 */
    public byte[] encodeRerankUpstream(GatewayRerankRequest request, String upstreamModelId, String protocol) {
        Map<String, Object> out = new LinkedHashMap<>();
        if ("dashscope".equals(protocol)) {
            out.put("model", upstreamModelId);
            Map<String, Object> input = new LinkedHashMap<>();
            input.put("query", request.query());
            input.put("documents", request.documents());
            out.put("input", input);
            if (request.top_n() != null) {
                Map<String, Object> parameters = new LinkedHashMap<>();
                parameters.put("top_n", request.top_n());
                out.put("parameters", parameters);
            }
            return lenient.writeValueAsBytes(out);
        }
        out.put("model", upstreamModelId);
        out.put("query", request.query());
        out.put("documents", request.documents());
        if (request.top_n() != null) {
            out.put("top_n", request.top_n());
        }
        return lenient.writeValueAsBytes(out);
    }

    /**
     * 重排响应归一（§6.5.7）：dashscope 取 output.results，openai 取顶层 results；
     * 输出统一 {results:[{index,relevance_score}], usage}。结构非法显式抛错（由控制器包装为
     * GATEWAY_UPSTREAM_REJECTED 语义），不静默透传。
     */
    public String normalizeRerankResponse(String upstreamBody, String protocol) {
        tools.jackson.databind.JsonNode root;
        try {
            root = lenient.readTree(upstreamBody);
        } catch (Exception e) {
            throw new IllegalArgumentException("上游重排响应不是合法 JSON");
        }
        if (root == null || !root.isObject()) {
            throw new IllegalArgumentException("上游重排响应必须是 JSON 对象");
        }
        tools.jackson.databind.JsonNode resultsNode = "dashscope".equals(protocol)
                ? root.path("output").path("results")
                : root.path("results");
        if (!resultsNode.isArray()) {
            throw new IllegalArgumentException("上游重排响应缺少 results 数组");
        }
        tools.jackson.databind.node.ObjectNode normalized = lenient.createObjectNode();
        tools.jackson.databind.node.ArrayNode results = normalized.putArray("results");
        for (tools.jackson.databind.JsonNode item : resultsNode) {
            if (!item.isObject()) {
                throw new IllegalArgumentException("上游重排结果项必须是对象");
            }
            tools.jackson.databind.JsonNode index = item.path("index");
            if (!index.isIntegralNumber() || !index.canConvertToInt()) {
                throw new IllegalArgumentException("上游重排结果 index 必须是整数");
            }
            tools.jackson.databind.node.ObjectNode entry = results.addObject();
            entry.put("index", index.asInt());
            tools.jackson.databind.JsonNode score = item.path("relevance_score");
            if (score.isMissingNode()) {
                entry.putNull("relevance_score");
            } else {
                entry.set("relevance_score", score);
            }
        }
        tools.jackson.databind.JsonNode usage = root.path("usage");
        if (usage.isObject()) {
            normalized.set("usage", usage);
        }
        return normalized.toString();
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
        if (request.thinking() != null) fields.put("thinking", request.thinking());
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
