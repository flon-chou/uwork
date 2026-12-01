package com.uwork.server.modelgateway.channel.dto;

import com.uwork.server.modelgateway.adapter.dto.StrictDtoFields;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/** 渠道模型可编辑上游模型标识与运营标注的能力标签；至少提供一项。 */
@JsonDeserialize(using = ChannelModelPatchRequest.Deserializer.class)
public record ChannelModelPatchRequest(String upstream_model_id, List<String> capabilities) {

    public static final class Deserializer extends StdDeserializer<ChannelModelPatchRequest> {
        private static final Set<String> FIELDS = Set.of("upstream_model_id", "capabilities");

        public Deserializer() {
            super(ChannelModelPatchRequest.class);
        }

        @Override
        public ChannelModelPatchRequest deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            StrictDtoFields.validate(node, FIELDS);
            return new ChannelModelPatchRequest(
                    StrictDtoFields.text(node, "upstream_model_id"),
                    readCapabilities(node.path("capabilities")));
        }

        private static List<String> readCapabilities(JsonNode node) {
            if (node.isMissingNode() || node.isNull()) {
                return null;
            }
            if (!node.isArray()) {
                throw new IllegalArgumentException("capabilities 必须是数组");
            }
            List<String> values = new ArrayList<>();
            for (JsonNode value : node) {
                if (!value.isTextual()) {
                    throw new IllegalArgumentException("capabilities 元素必须是字符串");
                }
                values.add(value.asText());
            }
            return values;
        }
    }
}
