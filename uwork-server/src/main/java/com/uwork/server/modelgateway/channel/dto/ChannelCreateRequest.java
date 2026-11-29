package com.uwork.server.modelgateway.channel.dto;

import com.uwork.server.modelgateway.adapter.dto.StrictDtoFields;
import jakarta.validation.constraints.NotBlank;
import java.util.Set;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/** 渠道创建请求，预设只提交供应商、名称与密钥。 */
@JsonDeserialize(using = ChannelCreateRequest.Deserializer.class)
public record ChannelCreateRequest(
        @NotBlank String name,
        @NotBlank String provider,
        @NotBlank String api_key,
        String custom_base_url,
        String custom_protocol) {

    public static final class Deserializer extends StdDeserializer<ChannelCreateRequest> {
        private static final Set<String> FIELDS = Set.of(
                "name", "provider", "api_key", "custom_base_url", "custom_protocol");

        public Deserializer() {
            super(ChannelCreateRequest.class);
        }

        @Override
        public ChannelCreateRequest deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            StrictDtoFields.validate(node, FIELDS);
            return new ChannelCreateRequest(
                    StrictDtoFields.text(node, "name"),
                    StrictDtoFields.text(node, "provider"),
                    StrictDtoFields.text(node, "api_key"),
                    StrictDtoFields.text(node, "custom_base_url"),
                    StrictDtoFields.text(node, "custom_protocol"));
        }
    }
}
