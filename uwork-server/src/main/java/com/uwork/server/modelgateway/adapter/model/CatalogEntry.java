package com.uwork.server.modelgateway.adapter.model;

import com.uwork.server.modelgateway.adapter.service.ChannelJson;
import com.fasterxml.jackson.annotation.JsonProperty;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/** 渠道目录条目（平台统一模型 → 上游模型标识）。 */
@JsonDeserialize(using = CatalogEntry.Deserializer.class)
public record CatalogEntry(
        @JsonProperty("model_id") String modelId,
        @JsonProperty("upstream_model_id") String upstreamModelId) {

    public CatalogEntry {
        if (modelId == null || modelId.isBlank()) {
            throw new IllegalArgumentException("model_catalog.model_id 必须是非空字符串");
        }
        if (upstreamModelId == null || upstreamModelId.isBlank()) {
            throw new IllegalArgumentException("model_catalog.upstream_model_id 必须是非空字符串");
        }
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
                    node.path("upstream_model_id").asText());
        }
    }

    /** 已登记字段（越界字段拒绝；§9.5 防线）。 */
    static final java.util.Set<String> CATALOG_ENTRY_FIELDS = java.util.Set.of("model_id", "upstream_model_id");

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
