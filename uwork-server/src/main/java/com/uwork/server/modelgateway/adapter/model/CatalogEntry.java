package com.uwork.server.modelgateway.adapter.model;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Set;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/** 渠道目录条目（平台统一模型 → 上游模型标识；capabilities 为运营标注的展示标签）。 */
@JsonDeserialize(using = CatalogEntry.Deserializer.class)
public record CatalogEntry(
        @JsonProperty("model_id") String modelId,
        @JsonProperty("upstream_model_id") String upstreamModelId,
        @JsonInclude(JsonInclude.Include.NON_EMPTY)
        @JsonProperty("capabilities")
        List<String> capabilities) {

    /** 能力标签登记值（软件设计 §9.5）；仅列表展示，不参与路由、计费与就绪判定。 */
    public static final List<String> CAPABILITY_ORDER =
            List.of("text", "thinking", "vision", "omni", "speech-recognition", "speech-synthesis",
                    "realtime-voice", "image", "video", "3d-generation", "world-model",
                    "audio-understanding", "embedding", "rerank");

    public static final Set<String> CAPABILITIES = Set.copyOf(CAPABILITY_ORDER);

    /** 平台模型 ID 列宽：覆盖层、价格与调用记录表的 model_id 均为 VARCHAR(96)，超出即无法落库。 */
    public static final int MODEL_ID_MAX_LENGTH = 96;

    public CatalogEntry(String modelId, String upstreamModelId) {
        this(modelId, upstreamModelId, List.of());
    }

    /**
     * 添加渠道模型时由服务端生成平台模型 ID：供应商标识 + "/" + 上游模型 ID（ADR-028）。
     * 上游模型 ID 本身可含斜杠；生成结果超过列宽即拒绝，不截断。
     */
    public static CatalogEntry forUpstream(
            String provider, String upstreamModelId, List<String> capabilities) {
        if (provider == null || provider.isBlank()) {
            throw new IllegalArgumentException("供应商标识必须是非空字符串");
        }
        if (upstreamModelId == null || upstreamModelId.isBlank()) {
            throw new IllegalArgumentException("upstream_model_id 必须是非空字符串");
        }
        String modelId = provider + "/" + upstreamModelId;
        // 列宽按字符计（MySQL VARCHAR 语义），不能直接用 UTF-16 码元数
        int length = modelId.codePointCount(0, modelId.length());
        if (length > MODEL_ID_MAX_LENGTH) {
            throw new IllegalArgumentException("平台模型 ID 超过长度上限 " + MODEL_ID_MAX_LENGTH
                    + "（供应商标识 + \"/\" + 上游模型 ID 共 " + length + " 字符），请缩短上游模型 ID");
        }
        return new CatalogEntry(modelId, upstreamModelId, capabilities);
    }

    public CatalogEntry {
        if (modelId == null || modelId.isBlank()) {
            throw new IllegalArgumentException("model_catalog.model_id 必须是非空字符串");
        }
        if (upstreamModelId == null || upstreamModelId.isBlank()) {
            throw new IllegalArgumentException("model_catalog.upstream_model_id 必须是非空字符串");
        }
        capabilities = normalizeCapabilities(capabilities);
    }

    private static List<String> normalizeCapabilities(List<String> values) {
        if (values == null || values.isEmpty()) {
            return List.of();
        }
        for (String value : values) {
            if (value == null || !CAPABILITIES.contains(value)) {
                throw new IllegalArgumentException("model_catalog.capabilities 含未登记值：" + value);
            }
        }
        return CAPABILITY_ORDER.stream().filter(values::contains).toList();
    }

    /** 严格解码：拒绝数字标识与未登记字段，避免 Jackson 标量强转掩盖契约错误。 */
    public static final class Deserializer extends StdDeserializer<CatalogEntry> {

        public Deserializer() {
            super(CatalogEntry.class);
        }

        @Override
        public CatalogEntry deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            validateShape(node);
            return new CatalogEntry(
                    node.path("model_id").asText(),
                    node.path("upstream_model_id").asText(),
                    readCapabilities(node.path("capabilities")));
        }
    }

    /** 已登记字段（越界字段拒绝；§9.5 防线）。 */
    static final java.util.Set<String> CATALOG_ENTRY_FIELDS =
            java.util.Set.of("model_id", "upstream_model_id", "capabilities");

    /** 目录条目形状校验（service 层与反序列化器共用；model 层自有，不反向依赖 service）。 */
    public static void validateShape(tools.jackson.databind.JsonNode node) {
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("model_catalog 元素必须是 JSON 对象");
        }
        rejectUnknownFields(node, CATALOG_ENTRY_FIELDS, "model_catalog");
        tools.jackson.databind.JsonNode modelId = node.path("model_id");
        tools.jackson.databind.JsonNode upstreamId = node.path("upstream_model_id");
        if (!modelId.isTextual() || modelId.asText().isBlank()) {
            throw new IllegalArgumentException("model_catalog.model_id 必须是非空字符串");
        }
        if (!upstreamId.isTextual() || upstreamId.asText().isBlank()) {
            throw new IllegalArgumentException("model_catalog.upstream_model_id 必须是非空字符串");
        }
        tools.jackson.databind.JsonNode capabilities = node.path("capabilities");
        if (!capabilities.isMissingNode() && !capabilities.isNull()) {
            if (!capabilities.isArray()) {
                throw new IllegalArgumentException("model_catalog.capabilities 必须是数组");
            }
            for (tools.jackson.databind.JsonNode capability : capabilities) {
                if (!capability.isTextual() || !CAPABILITIES.contains(capability.asText())) {
                    throw new IllegalArgumentException("model_catalog.capabilities 含未登记值");
                }
            }
        }
    }

    public static List<String> readCapabilities(JsonNode node) {
        if (node == null || !node.isArray()) {
            return List.of();
        }
        java.util.List<String> values = new java.util.ArrayList<>();
        for (JsonNode value : node) {
            values.add(value.asText());
        }
        return values;
    }

    private static void rejectUnknownFields(
            tools.jackson.databind.JsonNode node, java.util.Set<String> allowed, String path) {
        for (String field : node.propertyNames()) {
            if (!allowed.contains(field)) {
                throw new IllegalArgumentException(path + " 含未登记字段：" + field);
            }
        }
    }
}
