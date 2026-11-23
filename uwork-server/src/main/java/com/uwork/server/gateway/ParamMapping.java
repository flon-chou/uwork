package com.uwork.server.gateway;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/**
 * 渠道参数映射（param_mapping）：透传白名单、原生字段重命名与已登记的转发协议。
 * protocol 保留既有 Anthropic 渠道契约；缺省按 OpenAI 兼容协议处理。
 */
@JsonDeserialize(using = ParamMapping.Deserializer.class)
public record ParamMapping(
        @JsonProperty("passthrough_fields") List<String> passthroughFields,
        @JsonProperty("rename") Map<String, String> rename,
        @JsonProperty("protocol") String protocol) {

    public ParamMapping(List<String> passthroughFields, Map<String, String> rename) {
        this(passthroughFields, rename, "openai");
    }

    public ParamMapping {
        if (passthroughFields == null || passthroughFields.isEmpty()) {
            throw new IllegalArgumentException("param_mapping 缺少非空 passthrough_fields 数组");
        }
        for (String field : passthroughFields) {
            if (field == null || field.isBlank()) {
                throw new IllegalArgumentException("passthrough_fields 元素必须是非空字符串");
            }
        }
        Map<String, String> validatedRename = new LinkedHashMap<>();
        if (rename != null) {
            for (Map.Entry<String, String> entry : rename.entrySet()) {
                if (entry.getKey() == null
                        || entry.getKey().isBlank()
                        || entry.getValue() == null
                        || entry.getValue().isBlank()) {
                    throw new IllegalArgumentException("param_mapping.rename 键和值必须是非空字符串");
                }
                validatedRename.put(entry.getKey(), entry.getValue());
            }
        }
        passthroughFields = List.copyOf(passthroughFields);
        rename = Collections.unmodifiableMap(validatedRename);
        protocol = protocol == null || protocol.isBlank() ? "openai" : protocol;
    }

    /** 严格解码：先校验原始 JSON 类型，避免数字被自动强转为字符串。 */
    public static final class Deserializer extends StdDeserializer<ParamMapping> {

        public Deserializer() {
            super(ParamMapping.class);
        }

        @Override
        public ParamMapping deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            ChannelJson.validateParamMapping(node);
            List<String> fields = new ArrayList<>();
            for (JsonNode field : node.path("passthrough_fields")) {
                fields.add(field.asText());
            }
            Map<String, String> rename = new LinkedHashMap<>();
            for (Map.Entry<String, JsonNode> entry : node.path("rename").properties()) {
                rename.put(entry.getKey(), entry.getValue().asText());
            }
            JsonNode protocol = node.path("protocol");
            return new ParamMapping(fields, rename, protocol.isMissingNode() ? null : protocol.asText());
        }
    }
}
