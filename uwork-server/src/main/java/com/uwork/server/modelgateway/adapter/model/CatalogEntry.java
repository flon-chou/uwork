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
            ChannelJson.validateCatalogEntry(node);
            return new CatalogEntry(
                    node.path("model_id").asText(),
                    node.path("upstream_model_id").asText());
        }
    }
}
