package com.uwork.server.gateway;

import com.fasterxml.jackson.annotation.JsonInclude;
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
 * 字段缺省在创建时补齐；PATCH 中 null 表示省略并从库中原 JSON 保留。
 * protocol 仅允许精确的 openai/anthropic，缺省按 OpenAI 兼容协议处理。
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonDeserialize(using = ParamMapping.Deserializer.class)
public record ParamMapping(
        @JsonProperty("passthrough_fields") List<String> passthroughFields,
        @JsonProperty("rename") Map<String, String> rename,
        @JsonProperty("protocol") String protocol) {

    public static final String OPENAI = "openai";
    public static final String ANTHROPIC = "anthropic";

    public ParamMapping(List<String> passthroughFields, Map<String, String> rename) {
        this(passthroughFields, rename, OPENAI);
    }

    public ParamMapping {
        if (passthroughFields != null) {
            if (passthroughFields.isEmpty()) {
                throw new IllegalArgumentException("param_mapping 缺少非空 passthrough_fields 数组");
            }
            for (String field : passthroughFields) {
                if (field == null || field.isBlank()) {
                    throw new IllegalArgumentException("passthrough_fields 元素必须是非空字符串");
                }
            }
            passthroughFields = List.copyOf(passthroughFields);
        }
        if (rename != null) {
            Map<String, String> validatedRename = new LinkedHashMap<>();
            for (Map.Entry<String, String> entry : rename.entrySet()) {
                if (entry.getKey() == null
                        || entry.getKey().isBlank()
                        || entry.getValue() == null
                        || entry.getValue().isBlank()) {
                    throw new IllegalArgumentException("param_mapping.rename 键和值必须是非空字符串");
                }
                validatedRename.put(entry.getKey(), entry.getValue());
            }
            rename = Collections.unmodifiableMap(validatedRename);
        }
        if (protocol != null && !OPENAI.equals(protocol) && !ANTHROPIC.equals(protocol)) {
            throw new IllegalArgumentException("param_mapping.protocol 仅允许 openai/anthropic");
        }
    }

    /** 创建请求补齐缺省字段；局部更新不得调用此方法覆盖库中已省略字段。 */
    public ParamMapping withDefaults() {
        if (passthroughFields == null) {
            throw new IllegalArgumentException("param_mapping 缺少非空 passthrough_fields 数组");
        }
        return new ParamMapping(
                passthroughFields,
                rename == null ? Map.of() : rename,
                protocol == null ? OPENAI : protocol);
    }

    /** 严格解码：先校验原始 JSON 类型，避免数字被自动强转为字符串。 */
    public static final class Deserializer extends StdDeserializer<ParamMapping> {

        public Deserializer() {
            super(ParamMapping.class);
        }

        @Override
        public ParamMapping deserialize(JsonParser parser, DeserializationContext context) {
            JsonNode node = parser.readValueAsTree();
            ChannelJson.validateParamMappingInput(node);
            List<String> fields = null;
            JsonNode fieldsNode = node.path("passthrough_fields");
            if (!fieldsNode.isMissingNode() && !fieldsNode.isNull()) {
                fields = new ArrayList<>();
                for (JsonNode field : fieldsNode) {
                    fields.add(field.asText());
                }
            }
            Map<String, String> rename = null;
            JsonNode renameNode = node.path("rename");
            if (!renameNode.isMissingNode() && !renameNode.isNull()) {
                rename = new LinkedHashMap<>();
                for (Map.Entry<String, JsonNode> entry : renameNode.properties()) {
                    rename.put(entry.getKey(), entry.getValue().asText());
                }
            }
            JsonNode protocol = node.path("protocol");
            return new ParamMapping(
                    fields,
                    rename,
                    protocol.isMissingNode() || protocol.isNull() ? null : protocol.asText());
        }
    }
}
