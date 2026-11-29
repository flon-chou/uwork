package com.uwork.server.modelgateway.channel.dto;

import com.uwork.server.modelgateway.adapter.dto.StrictDtoFields;
import jakarta.validation.constraints.NotBlank;
import java.util.Set;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/** 渠道模型只允许编辑上游模型标识。 */
@JsonDeserialize(using = ChannelModelPatchRequest.Deserializer.class)
public record ChannelModelPatchRequest(@NotBlank String upstream_model_id) {

    public static final class Deserializer extends StdDeserializer<ChannelModelPatchRequest> {
        private static final Set<String> FIELDS = Set.of("upstream_model_id");

        public Deserializer() {
            super(ChannelModelPatchRequest.class);
        }

        @Override
        public ChannelModelPatchRequest deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            StrictDtoFields.validate(node, FIELDS);
            return new ChannelModelPatchRequest(StrictDtoFields.text(node, "upstream_model_id"));
        }
    }
}
