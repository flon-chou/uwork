package com.uwork.server.modelgateway.channel.dto;

import com.uwork.server.modelgateway.adapter.dto.StrictDtoFields;
import java.util.List;
import java.util.Set;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/** 渠道模型可编辑上游模型标识、运营标注的能力标签与快照运营覆盖（窗口、向量维度、支持档位）；至少提供一项。 */
@JsonDeserialize(using = ChannelModelPatchRequest.Deserializer.class)
public record ChannelModelPatchRequest(String upstream_model_id, List<String> capabilities, JsonNode windowOverrides) {

    public static final class Deserializer extends StdDeserializer<ChannelModelPatchRequest> {
        private static final Set<String> FIELDS = Set.of("upstream_model_id", "capabilities", "context_window",
                "max_output_tokens", "thinking_levels", "embedding_dimensions");

        public Deserializer() {
            super(ChannelModelPatchRequest.class);
        }

        @Override
        public ChannelModelPatchRequest deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            StrictDtoFields.validate(node, FIELDS);
            tools.jackson.databind.node.ObjectNode windows = tools.jackson.databind.node.JsonNodeFactory.instance.objectNode();
            for (String field : List.of("context_window", "max_output_tokens")) {
                if (!node.has(field)) continue;
                JsonNode value = node.get(field);
                if (!value.isNull() && (!value.isIntegralNumber() || !value.canConvertToLong() || value.asLong() <= 0)) {
                    throw new IllegalArgumentException(field + " 必须为正整数或 null");
                }
                windows.set(field, value);
            }
            if (node.has("embedding_dimensions")) {
                JsonNode value = node.get("embedding_dimensions");
                if (!value.isNull() && (!value.isIntegralNumber() || !value.canConvertToInt() || value.asInt() <= 0)) {
                    throw new IllegalArgumentException("embedding_dimensions 必须为正整数或 null");
                }
                windows.set("embedding_dimensions", value);
            }
            if (node.has("thinking_levels")) {
                JsonNode levels = node.get("thinking_levels");
                if (!levels.isNull() && !levels.isArray()) {
                    throw new IllegalArgumentException("thinking_levels 必须是档位数组或 null");
                }
                if (levels.isArray()) {
                    for (JsonNode item : levels) {
                        if (!item.isTextual()) throw new IllegalArgumentException("thinking_levels 元素必须是字符串");
                    }
                }
                windows.set("thinking_levels", levels);
            }
            return new ChannelModelPatchRequest(
                    StrictDtoFields.text(node, "upstream_model_id"),
                    StrictDtoFields.stringList(node, "capabilities"), windows);
        }
    }
}
