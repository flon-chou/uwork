package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

public final class NativeModelCatalogService {
    public static final List<String> WINDOW_FIELDS = List.of("context_window", "max_input_tokens",
            "max_output_tokens", "max_reasoning_tokens", "reasoning_max_input_tokens", "reasoning_max_output_tokens");
    public static final List<String> JSON_FIELDS = List.of("capabilities_raw", "capabilities_norm",
            "request_modality", "response_modality", "features", "equivalent_snapshot", "offline_info", "prices_raw",
            "operator_overrides");
    public static final List<String> TEXT_FIELDS = List.of("model_id", "upstream_model_id", "name", "description",
            "provider", "inference_provider", "published_time");

    private NativeModelCatalogService() {}

    public static ObjectNode empty(ObjectMapper mapper, String upstreamId) {
        ObjectNode result = mapper.createObjectNode();
        TEXT_FIELDS.forEach(field -> result.putNull(field));
        WINDOW_FIELDS.forEach(field -> result.putNull(field));
        result.putNull("embedding_dimensions");
        JSON_FIELDS.forEach(field -> result.putNull(field));
        result.put("upstream_model_id", upstreamId);
        result.putNull("thinking_levels");
        result.putNull("default_level");
        result.putObject("operator_overrides");
        for (String field : List.of("request_modality", "response_modality", "features", "prices_raw")) {
            result.putArray(field);
        }
        return result;
    }

    /**
     * OpenAI 兼容端点（含自定义地址）的 {@code data[]} 条目：只取 {@code id}，能力、窗口与思考档位一律未知。
     * 兼容端点的附带字段没有登记契约，不能按供应商猜原生字段，也不套用官方文档预置。
     */
    public static ObjectNode compatible(ObjectMapper mapper, JsonNode model) {
        JsonNode id = model.path("id");
        if (!model.isObject() || !id.isTextual() || id.asText().isBlank() || id.asText().length() > 512) {
            throw invalid();
        }
        return empty(mapper, id.asText().strip());
    }

    /** 供应商原生模型端点的条目，按该供应商登记的原生格式解析。 */
    public static ObjectNode parse(ObjectMapper mapper, String provider, JsonNode model) {
        String idField = "dashscope".equals(provider) ? "model" : "id";
        JsonNode id = model.path(idField);
        if (!model.isObject() || !id.isTextual() || id.asText().isBlank() || id.asText().length() > 512) {
            throw invalid();
        }
        ObjectNode result = empty(mapper, id.asText().strip());
        if ("dashscope".equals(provider)) {
            for (String field : List.of("name", "description", "provider", "inference_provider", "published_time",
                    "equivalent_snapshot")) {
                result.set(field, model.path(field).isMissingNode() ? mapper.nullNode() : model.path(field));
            }
            for (String field : WINDOW_FIELDS) {
                result.set(field, number(mapper, model.path("model_info").path(field)));
            }
            // 向量维度：上游未提供或非正整数（如 0）按未提供记 null，由运营补齐
            JsonNode dimensions = number(mapper, model.path("model_info").path("embedding_dimensions"));
            result.set("embedding_dimensions", dimensions.isIntegralNumber() && dimensions.canConvertToInt()
                    && dimensions.asInt() > 0 ? dimensions : mapper.nullNode());
            JsonNode raw = array(mapper, model.path("capabilities"));
            result.set("capabilities_raw", raw);
            result.set("capabilities_norm", raw.isNull() ? mapper.nullNode() : dashscopeCapabilities(mapper, raw));
            for (String field : List.of("request_modality", "response_modality")) {
                JsonNode value = array(mapper, model.path("inference_metadata").path(field));
                result.set(field, value.isNull() ? mapper.createArrayNode() : value);
            }
            for (String field : List.of("features", "prices")) {
                JsonNode value = array(mapper, model.path(field));
                result.set("prices".equals(field) ? "prices_raw" : field,
                        value.isNull() ? mapper.createArrayNode() : value);
            }
            ObjectNode offline = result.putObject("offline_info");
            for (String field : List.of("inference_offline_info", "deploy_offline_info", "ft_offline_info")) {
                if (model.has(field)) offline.set(field, model.get(field));
            }
        } else if ("deepseek".equals(provider)) {
            result.set("name", model.has("name") ? model.get("name") : mapper.nullNode());
            result.set("context_window", number(mapper, model.path("context_window")));
            result.set("max_output_tokens", number(mapper, model.path("max_output_tokens")));
            JsonNode input = array(mapper, model.path("input_modalities"));
            JsonNode output = array(mapper, model.path("output_modalities"));
            JsonNode levels = array(mapper, model.path("effort").path("supported_levels"));
            result.set("request_modality", input.isNull() ? mapper.createArrayNode() : input);
            result.set("response_modality", output.isNull() ? mapper.createArrayNode() : output);
            Set<String> labels = new LinkedHashSet<>();
            if (!input.isNull()) {
                for (JsonNode value : input) {
                    if ("text".equals(value.asText())) labels.add("text");
                    if ("image".equals(value.asText())) labels.add("vision");
                }
            }
            if (!levels.isNull() && !levels.isEmpty()) labels.add("thinking");
            ObjectNode raw = mapper.createObjectNode();
            if (!input.isNull()) raw.set("input_modalities", input);
            if (!output.isNull()) raw.set("output_modalities", output);
            if (model.has("effort")) raw.set("effort", model.get("effort"));
            result.set("capabilities_raw", raw.isEmpty() ? mapper.nullNode() : raw);
            result.set("capabilities_norm", raw.isEmpty() ? mapper.nullNode() : ordered(mapper, labels));
            // 上游返回档位字段：与平台五档取交集，默认档不在交集或缺失时按回落规则取
            List<String> supported = ThinkingLevelPolicy.intersect(levels);
            if (supported != null) {
                result.set("thinking_levels", mapper.valueToTree(supported));
                JsonNode upstreamDefault = model.path("effort").path("default_level");
                String defaultLevel = ThinkingLevelPolicy.resolveDefault(supported,
                        upstreamDefault.isTextual() ? upstreamDefault.asText() : null);
                if (defaultLevel == null) result.putNull("default_level");
                else result.put("default_level", defaultLevel);
            }
        } else if ("moonshot".equals(provider)) {
            result.set("context_window", number(mapper, model.path("context_length")));
            ObjectNode raw = mapper.createObjectNode();
            Set<String> labels = new LinkedHashSet<>();
            for (String field : List.of("supports_reasoning", "supports_image_in", "supports_video_in")) {
                JsonNode value = model.path(field);
                if (value.isNull() || value.isMissingNode()) continue;
                if (!value.isBoolean()) throw invalid();
                raw.set(field, value);
                if (value.asBoolean()) labels.add("supports_reasoning".equals(field) ? "thinking" : "vision");
            }
            if (!raw.isEmpty()) labels.add("text");
            result.set("capabilities_raw", raw.isEmpty() ? mapper.nullNode() : raw);
            result.set("capabilities_norm", raw.isEmpty() ? mapper.nullNode() : ordered(mapper, labels));
        }
        // 仅已登记的原生端点（endpoint != null 才会调 parse）按供应商与模型族套用官方文档预置
        if (!"deepseek".equals(provider)) applyDocPreset(mapper, result, provider, id.asText().strip());
        return result;
    }

    /** 文档预置：接口不返回档位但官方文档有档位的供应商按模型族写入支持档位与默认档。 */
    private static void applyDocPreset(ObjectMapper mapper, ObjectNode result, String provider, String upstreamId) {
        ThinkingLevelPolicy.Preset preset = ThinkingLevelPolicy.docPreset(provider, upstreamId);
        if (preset == null) return;
        result.set("thinking_levels", mapper.valueToTree(preset.levels()));
        if (preset.defaultLevel() == null) result.putNull("default_level");
        else result.put("default_level", preset.defaultLevel());
    }

    private static JsonNode dashscopeCapabilities(ObjectMapper mapper, JsonNode raw) {
        Set<String> labels = new LinkedHashSet<>();
        for (JsonNode value : raw) {
            if (!value.isTextual()) throw invalid();
            labels.addAll(switch (value.asText()) {
                case "TG" -> List.of("text");
                case "Reasoning" -> List.of("thinking");
                case "VU" -> List.of("vision");
                case "Multimodal-Omni" -> List.of("omni");
                case "Realtime-Omni" -> List.of("omni", "realtime-voice");
                case "ASR", "Realtime-ASR" -> List.of("speech-recognition");
                case "TTS", "Realtime-Text-to-Speech" -> List.of("speech-synthesis");
                case "Realtime-Chatting", "Realtime-Audio-Translate" -> List.of("realtime-voice");
                case "IG" -> List.of("image");
                case "VG" -> List.of("video");
                case "3D-generation" -> List.of("3d-generation");
                case "World-Model" -> List.of("world-model");
                // AU 未列入官方枚举，按 qwen-audio-3.1-understanding 的名称与描述推断。
                case "AU" -> List.of("audio-understanding");
                case "ME" -> List.of("embedding");
                case "TR" -> List.of("rerank");
                default -> List.of();
            });
        }
        return ordered(mapper, labels);
    }

    private static JsonNode ordered(ObjectMapper mapper, Set<String> labels) {
        return mapper.valueToTree(CatalogEntry.CAPABILITY_ORDER.stream().filter(labels::contains).toList());
    }

    private static JsonNode array(ObjectMapper mapper, JsonNode value) {
        if (value.isNull() || value.isMissingNode()) return mapper.nullNode();
        if (!value.isArray()) throw invalid();
        return value;
    }

    private static JsonNode number(ObjectMapper mapper, JsonNode value) {
        if (value.isNull() || value.isMissingNode()) return mapper.nullNode();
        if (!value.isIntegralNumber() || !value.canConvertToLong() || value.asLong() < 0) throw invalid();
        return value;
    }

    private static ApiException invalid() {
        return new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                "上游模型列表响应格式无效");
    }
}
