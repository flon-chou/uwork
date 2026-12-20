package com.uwork.server.modelgateway.adapter.dto;

import java.util.List;
import java.util.Set;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/**
 * 添加渠道模型的请求条目：只受理上游模型 ID 与能力标签。
 *
 * <p>平台模型 ID 由服务端按「供应商标识/上游模型 ID」生成（ADR-028），请求携带 {@code model_id}
 * 属未登记字段，按严格校验拒收，不留兼容。
 */
@JsonDeserialize(using = ModelAddRequest.Deserializer.class)
public record ModelAddRequest(String upstream_model_id, List<String> capabilities) {

    public static final class Deserializer extends StdDeserializer<ModelAddRequest> {
        private static final Set<String> FIELDS = Set.of("upstream_model_id", "capabilities");

        public Deserializer() {
            super(ModelAddRequest.class);
        }

        @Override
        public ModelAddRequest deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            StrictDtoFields.validate(node, FIELDS);
            return new ModelAddRequest(
                    StrictDtoFields.text(node, "upstream_model_id"),
                    StrictDtoFields.stringList(node, "capabilities"));
        }
    }
}
