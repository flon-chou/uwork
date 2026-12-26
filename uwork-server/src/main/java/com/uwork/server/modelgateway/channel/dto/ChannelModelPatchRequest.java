package com.uwork.server.modelgateway.channel.dto;

import com.uwork.server.modelgateway.adapter.dto.StrictDtoFields;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.common.ModelPurpose;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.deser.std.StdDeserializer;

/**
 * 渠道模型可编辑上游模型标识、运营标注的能力标签与快照运营覆盖（窗口、向量维度、支持档位、
 * 模型用途、计价形态与向量维度规格）；至少提供一项。
 * model_purpose/billing_profile/embedding_dimension_options/embedding_dimension_default 进入快照
 * operator_overrides，不属于 capabilities。
 */
@JsonDeserialize(using = ChannelModelPatchRequest.Deserializer.class)
public record ChannelModelPatchRequest(String upstream_model_id, List<String> capabilities, JsonNode windowOverrides) {

    /** 显式访问器：覆盖字段统一保存在 windowOverrides（快照 operator_overrides 输入）。 */
    public String model_purpose() {
        return textOrNull(windowOverrides, "model_purpose");
    }

    public String billing_profile() {
        return textOrNull(windowOverrides, "billing_profile");
    }

    public List<Integer> embedding_dimension_options() {
        JsonNode value = windowOverrides == null ? null : windowOverrides.get("embedding_dimension_options");
        if (value == null || value.isNull() || !value.isArray()) return null;
        List<Integer> result = new ArrayList<>();
        for (JsonNode item : value) result.add(item.asInt());
        return List.copyOf(result);
    }

    public Integer embedding_dimension_default() {
        JsonNode value = windowOverrides == null ? null : windowOverrides.get("embedding_dimension_default");
        return value == null || value.isNull() ? null : value.asInt();
    }

    private static String textOrNull(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }

    public static final class Deserializer extends StdDeserializer<ChannelModelPatchRequest> {
        private static final Set<String> FIELDS = Set.of("upstream_model_id", "capabilities", "context_window",
                "max_output_tokens", "thinking_levels", "embedding_dimensions",
                "model_purpose", "billing_profile", "embedding_dimension_options", "embedding_dimension_default");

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
            if (node.has("model_purpose")) {
                JsonNode value = node.get("model_purpose");
                if (value.isNull()) {
                    windows.putNull("model_purpose");
                } else {
                    if (!value.isTextual()) {
                        throw new IllegalArgumentException("model_purpose 必须是 chat/embedding/rerank/decision");
                    }
                    ModelPurpose purpose = ModelPurpose.ofCode(value.asText());
                    if (purpose == null || purpose == ModelPurpose.UNKNOWN) {
                        throw new IllegalArgumentException("model_purpose 必须是 chat/embedding/rerank/decision");
                    }
                    windows.put("model_purpose", purpose.code());
                }
            }
            if (node.has("billing_profile")) {
                JsonNode value = node.get("billing_profile");
                if (value.isNull()) {
                    windows.putNull("billing_profile");
                } else {
                    if (!value.isTextual()) {
                        throw new IllegalArgumentException("billing_profile 必须是已登记 profile");
                    }
                    BillingProfile profile = BillingProfile.ofCode(value.asText());
                    if (profile == null || profile == BillingProfile.UNKNOWN) {
                        throw new IllegalArgumentException("billing_profile 必须是已登记 profile");
                    }
                    windows.put("billing_profile", profile.code());
                }
            }
            if (node.has("embedding_dimension_options")) {
                JsonNode value = node.get("embedding_dimension_options");
                if (value.isNull()) {
                    windows.putNull("embedding_dimension_options");
                } else {
                    if (!value.isArray() || value.isEmpty()) {
                        throw new IllegalArgumentException("embedding_dimension_options 不能为空");
                    }
                    TreeSet<Integer> unique = new TreeSet<>();
                    for (JsonNode item : value) {
                        if (!item.isIntegralNumber() || !item.canConvertToInt() || item.asInt() <= 0) {
                            throw new IllegalArgumentException("embedding_dimension_options 元素必须为正整数");
                        }
                        if (!unique.add(item.asInt())) {
                            throw new IllegalArgumentException("embedding_dimension_options 不得重复");
                        }
                    }
                    tools.jackson.databind.node.ArrayNode options =
                            tools.jackson.databind.node.JsonNodeFactory.instance.arrayNode();
                    for (Integer dimension : unique) options.add(dimension);
                    windows.set("embedding_dimension_options", options);
                }
            }
            if (node.has("embedding_dimension_default")) {
                JsonNode value = node.get("embedding_dimension_default");
                if (!value.isNull() && (!value.isIntegralNumber() || !value.canConvertToInt() || value.asInt() <= 0)) {
                    throw new IllegalArgumentException("embedding_dimension_default 必须为正整数或 null");
                }
                windows.set("embedding_dimension_default", value);
            }
            return new ChannelModelPatchRequest(
                    StrictDtoFields.text(node, "upstream_model_id"),
                    StrictDtoFields.stringList(node, "capabilities"), windows);
        }
    }
}
