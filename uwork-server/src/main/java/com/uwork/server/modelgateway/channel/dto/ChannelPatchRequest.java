package com.uwork.server.modelgateway.channel.dto;

import com.uwork.server.modelgateway.adapter.dto.StrictDtoFields;
import java.util.Set;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/** 渠道局部更新请求，null 字段保持原值。 */
@JsonDeserialize(using = ChannelPatchRequest.Deserializer.class)
public record ChannelPatchRequest(
        String name,
        String api_key,
        String custom_base_url,
        String custom_protocol,
        String status) {

    public static final class Deserializer extends StdDeserializer<ChannelPatchRequest> {
        private static final Set<String> FIELDS = Set.of(
                "name", "api_key", "custom_base_url", "custom_protocol", "status");

        public Deserializer() {
            super(ChannelPatchRequest.class);
        }

        @Override
        public ChannelPatchRequest deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            StrictDtoFields.validate(node, FIELDS);
            return new ChannelPatchRequest(
                    StrictDtoFields.text(node, "name"),
                    StrictDtoFields.text(node, "api_key"),
                    StrictDtoFields.text(node, "custom_base_url"),
                    StrictDtoFields.text(node, "custom_protocol"),
                    StrictDtoFields.text(node, "status"));
        }
    }
}
