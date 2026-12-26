package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.modelgateway.relay.model.AnthropicMessagesRequest;
import com.uwork.server.modelgateway.relay.model.GatewayChatRequest;
import com.uwork.server.modelgateway.relay.model.GatewayEmbeddingsRequest;
import com.uwork.server.modelgateway.relay.model.GatewayDecisionRequest;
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

    private static final Set<String> RERANK_FIELDS =
            Set.of("model", "query", "documents", "top_n");

    /** 统一重排出口严格解码（§6.5.7）：白名单 model/query/documents/top_n，形状非法显式拒绝。 */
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
        List<String> texts = new ArrayList<>();
        for (tools.jackson.databind.JsonNode item : documents) {
            if (!item.isTextual() || item.asText().isBlank()) {
                throw new IllegalArgumentException("documents 必须是非空字符串数组");
            }
            texts.add(item.asText());
        }
        Integer topN = null;
        tools.jackson.databind.JsonNode topNode = root.get("top_n");
        if (topNode != null && !topNode.isNull()) {
            if (!topNode.isIntegralNumber() || !topNode.canConvertToInt() || topNode.asInt() <= 0
                    || topNode.asInt() > texts.size()) {
                throw new IllegalArgumentException("top_n 必须为正整数且不大于 documents 数量");
            }
            topN = topNode.asInt();
        }
        return new GatewayRerankRequest(model.asText(), query.asText(), List.copyOf(texts), topN);
    }

    /**
     * 重排上游请求体（§6.5.7）：DashScope 预设走原生 text-rerank 形态（input.query/documents 与 parameters.top_n）；
     * 自定义渠道走统一 {query,documents,top_n} 形态；均替换为上游模型 ID。
     */
    public byte[] encodeRerankUpstream(GatewayRerankRequest request, String upstreamModelId, boolean dashscopeNative) {
        tools.jackson.databind.node.ObjectNode out = lenient.createObjectNode();
        out.put("model", upstreamModelId);
        if (dashscopeNative) {
            tools.jackson.databind.node.ObjectNode input = out.putObject("input");
            input.put("query", request.query());
            tools.jackson.databind.node.ArrayNode documents = input.putArray("documents");
            for (String document : request.documents()) documents.add(document);
            if (request.top_n() != null) {
                out.putObject("parameters").put("top_n", request.top_n());
            }
        } else {
            out.put("query", request.query());
            tools.jackson.databind.node.ArrayNode documents = out.putArray("documents");
            for (String document : request.documents()) documents.add(document);
            if (request.top_n() != null) {
                out.put("top_n", request.top_n());
            }
        }
        return lenient.writeValueAsBytes(out);
    }


    private static final int DECISION_MAX_BODY_BYTES = 8 * 1024 * 1024;
    private static final int DECISION_MAX_QUESTIONS = 16;
    private static final int DECISION_MAX_IMAGES = 4;
    private static final int DECISION_MAX_CHOICE_CRITERIA = 255;
    private static final int DECISION_MAX_SCORE_CRITERIA = 255;
    private static final int DECISION_MIN_SCORE_CRITERIA = 2;
    private static final Set<String> DECISION_FIELDS =
            Set.of("model", "state", "questions", "image", "images", "assets");
    private static final Set<String> DECISION_QUESTION_FIELDS = Set.of("type", "instructions", "criteria");
    private static final Set<String> DECISION_QUESTION_TYPES = Set.of("noul", "choice", "score");
    private static final Set<String> DECISION_IMAGE_FIELDS = Set.of("url", "data_base64", "type");

    /** 统一决策出口严格解码（§6.5.8）：白名单、题型/题数/图片 Base64 与单请求字节上限。 */
    public GatewayDecisionRequest decodeDecision(byte[] rawBody) {
        if (rawBody == null || rawBody.length == 0) {
            throw new IllegalArgumentException("请求体不能为空");
        }
        if (rawBody.length > DECISION_MAX_BODY_BYTES) {
            throw new IllegalArgumentException("请求体超过 8 MiB 上限");
        }
        tools.jackson.databind.JsonNode root;
        try {
            root = lenient.readTree(rawBody);
        } catch (Exception e) {
            throw new IllegalArgumentException("请求体不是合法 JSON");
        }
        if (root == null || !root.isObject()) {
            throw new IllegalArgumentException("请求体必须是 JSON 对象");
        }
        for (String field : root.propertyNames()) {
            if (!DECISION_FIELDS.contains(field)) {
                throw new IllegalArgumentException("请求含未登记顶层字段：" + field);
            }
        }
        tools.jackson.databind.JsonNode model = root.get("model");
        if (model == null || !model.isTextual() || model.asText().isBlank()) {
            throw new IllegalArgumentException("model 必须是非空字符串");
        }
        tools.jackson.databind.JsonNode state = root.get("state");
        if (state == null || state.isNull() || !(state.isTextual() || state.isObject() || state.isArray())) {
            throw new IllegalArgumentException("state 必填且必须为字符串、对象或数组");
        }
        tools.jackson.databind.JsonNode questions = root.get("questions");
        if (questions == null || !questions.isObject()) {
            throw new IllegalArgumentException("questions 必须是非空对象");
        }
        int questionCount = 0;
        for (String questionId : questions.propertyNames()) {
            questionCount++;
            if (questionCount > DECISION_MAX_QUESTIONS) {
                throw new IllegalArgumentException("questions 不得超过 16 题");
            }
            if (questionId.isBlank()) {
                throw new IllegalArgumentException("questions 键不得为空白");
            }
            validateQuestion(questions.get(questionId));
        }
        if (questionCount == 0) {
            throw new IllegalArgumentException("questions 必须是非空对象");
        }
        validateDecisionImages(root);
        return new GatewayDecisionRequest(model.asText(), root);
    }

    private static void validateQuestion(tools.jackson.databind.JsonNode question) {
        if (question == null || !question.isObject()) {
            throw new IllegalArgumentException("题目必须是对象");
        }
        for (String field : question.propertyNames()) {
            if (!DECISION_QUESTION_FIELDS.contains(field)) {
                throw new IllegalArgumentException("题目含未登记字段：" + field);
            }
        }
        tools.jackson.databind.JsonNode typeNode = question.get("type");
        if (typeNode == null || !typeNode.isTextual() || !DECISION_QUESTION_TYPES.contains(typeNode.asText())) {
            throw new IllegalArgumentException("题目 type 必须为 noul/choice/score");
        }
        String type = typeNode.asText();
        tools.jackson.databind.JsonNode instructions = question.get("instructions");
        if (instructions != null && !instructions.isNull()
                && !(instructions.isTextual() || instructions.isObject() || instructions.isArray())) {
            throw new IllegalArgumentException("instructions 必须为字符串、对象或数组");
        }
        tools.jackson.databind.JsonNode criteria = question.get("criteria");
        if ("choice".equals(type)) {
            if (criteria == null || !criteria.isObject() || objectSize(criteria) < 1
                    || objectSize(criteria) > DECISION_MAX_CHOICE_CRITERIA) {
                throw new IllegalArgumentException("choice criteria 必须为 1–255 项对象");
            }
        } else if ("score".equals(type)) {
            if (criteria == null || !criteria.isArray() || criteria.size() < DECISION_MIN_SCORE_CRITERIA
                    || criteria.size() > DECISION_MAX_SCORE_CRITERIA) {
                throw new IllegalArgumentException("score criteria 必须为 2–255 级数组");
            }
        } else if (criteria != null && !criteria.isNull() && !criteria.isObject()) {
            throw new IllegalArgumentException("noul criteria 必须为对象");
        }
    }

    private static int objectSize(tools.jackson.databind.JsonNode node) {
        int count = 0;
        for (String ignored : node.propertyNames()) {
            count++;
        }
        return count;
    }

    private static void validateDecisionImages(tools.jackson.databind.JsonNode root) {
        int presentFields = 0;
        int totalImages = 0;
        tools.jackson.databind.JsonNode image = root.get("image");
        if (image != null && !image.isNull()) {
            presentFields++;
            validateImagePayload(image, "image", false);
            totalImages += 1;
        }
        tools.jackson.databind.JsonNode images = root.get("images");
        if (images != null && !images.isNull()) {
            presentFields++;
            if (!images.isArray() || images.isEmpty()) {
                throw new IllegalArgumentException("images 必须为非空数组");
            }
            for (tools.jackson.databind.JsonNode item : images) {
                validateImagePayload(item, "images", false);
                totalImages++;
            }
        }
        tools.jackson.databind.JsonNode assets = root.get("assets");
        if (assets != null && !assets.isNull()) {
            presentFields++;
            if (!assets.isObject() || assets.isEmpty()) {
                throw new IllegalArgumentException("assets 必须为非空对象");
            }
            for (String assetId : assets.propertyNames()) {
                if (assetId == null || assetId.isBlank()) {
                    throw new IllegalArgumentException("assets 键不得为空白");
                }
                validateImagePayload(assets.get(assetId), "assets", true);
                totalImages++;
            }
        }
        if (presentFields > 1) {
            throw new IllegalArgumentException("image/images/assets 至多提供一个");
        }
        if (totalImages > DECISION_MAX_IMAGES) {
            throw new IllegalArgumentException("图片不得超过 4 张");
        }
    }

    private static void validateImagePayload(
            tools.jackson.databind.JsonNode node, String field, boolean requireType) {
        if (!node.isObject()) {
            throw new IllegalArgumentException(field + " 图片必须为对象");
        }
        boolean hasUrl = false;
        boolean hasBase64 = false;
        boolean hasType = false;
        for (String key : node.propertyNames()) {
            if (!DECISION_IMAGE_FIELDS.contains(key)) {
                throw new IllegalArgumentException(field + " 图片含未登记字段：" + key);
            }
            tools.jackson.databind.JsonNode value = node.get(key);
            if (value == null || !value.isTextual()) {
                throw new IllegalArgumentException(field + " 图片字段必须为字符串");
            }
            String text = value.asText();
            if ("type".equals(key)) {
                if (!"image".equals(text)) {
                    throw new IllegalArgumentException(field + " 图片 type 必须为 image");
                }
                hasType = true;
            } else if ("url".equals(key)) {
                if (!text.startsWith("data:image/")) {
                    throw new IllegalArgumentException(field + " url 仅允许 data:image/ Data URL");
                }
                hasUrl = true;
            } else {
                if (text.isBlank() || text.contains("://") || text.startsWith("data:")) {
                    throw new IllegalArgumentException(field + " data_base64 必须为纯 Base64");
                }
                hasBase64 = true;
            }
        }
        if (requireType && !hasType) {
            throw new IllegalArgumentException(field + " 图片缺少 type=image");
        }
        if (hasUrl == hasBase64) {
            throw new IllegalArgumentException(field + " 图片必须且只能提供 url(Data URL) 或 data_base64 之一");
        }
    }

    /** 决策上游请求体（§6.5.8）：System One 形状；去除内部字段并替换为上游模型 ID。 */
    public byte[] encodeDecisionUpstream(GatewayDecisionRequest request, String upstreamModelId) {
        tools.jackson.databind.node.ObjectNode out;
        if (request.payload() instanceof tools.jackson.databind.node.ObjectNode object) {
            out = object.deepCopy();
        } else {
            out = lenient.createObjectNode();
            if (request.payload() != null) {
                for (String field : request.payload().propertyNames()) {
                    out.set(field, request.payload().get(field));
                }
            }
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
