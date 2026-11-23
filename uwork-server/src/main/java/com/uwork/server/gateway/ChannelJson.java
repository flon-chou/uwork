package com.uwork.server.gateway;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** 渠道 param_mapping / model_catalog / retry_policy 的 JSON 结构校验与强类型转换。 */
public final class ChannelJson {

    private static final Set<String> PARAM_MAPPING_FIELDS =
            Set.of("passthrough_fields", "rename", "protocol");
    private static final Set<String> RETRY_POLICY_FIELDS = Set.of("max_retries", "timeout_ms");
    private static final Set<String> CATALOG_ENTRY_FIELDS = Set.of("model_id", "upstream_model_id");

    private ChannelJson() {}

    /**
     * param_mapping 结构：{"passthrough_fields": ["model", ...], "rename": {"from": "to"}}。
     * passthrough_fields＝该渠道允许透传的顶层请求字段白名单；rename 与 protocol 可选。
     */
    public static void validateParamMapping(JsonNode node) {
        validateParamMapping(node, true);
    }

    /** 请求解码允许 PATCH 省略嵌套字段或显式传 null；创建写入前仍按完整结构校验。 */
    public static void validateParamMappingInput(JsonNode node) {
        validateParamMapping(node, false, true);
    }

    private static void validateParamMapping(JsonNode node, boolean requireWhitelist) {
        validateParamMapping(node, requireWhitelist, false);
    }

    private static void validateParamMapping(JsonNode node, boolean requireWhitelist, boolean allowNull) {
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("param_mapping 必须是 JSON 对象");
        }
        rejectUnknownFields(node, PARAM_MAPPING_FIELDS, "param_mapping");
        JsonNode fields = node.path("passthrough_fields");
        if (fields.isNull() && allowNull) {
            // PATCH 显式 null 与省略同义，保留库中旧值。
        } else if (fields.isMissingNode()) {
            if (requireWhitelist) {
                throw new IllegalArgumentException("param_mapping 缺少非空 passthrough_fields 数组");
            }
        } else {
            if (!fields.isArray() || fields.isEmpty()) {
                throw new IllegalArgumentException("param_mapping 缺少非空 passthrough_fields 数组");
            }
            for (JsonNode field : fields) {
                if (!field.isTextual() || field.asText().isBlank()) {
                    throw new IllegalArgumentException("passthrough_fields 元素必须是非空字符串");
                }
            }
        }
        JsonNode rename = node.path("rename");
        if (!rename.isMissingNode() && !(rename.isNull() && allowNull)) {
            if (!rename.isObject()) {
                throw new IllegalArgumentException("param_mapping.rename 必须是 JSON 对象");
            }
            for (Map.Entry<String, JsonNode> entry : rename.properties()) {
                if (entry.getKey().isBlank()
                        || !entry.getValue().isTextual()
                        || entry.getValue().asText().isBlank()) {
                    throw new IllegalArgumentException("param_mapping.rename 键和值必须是非空字符串");
                }
            }
        }
        JsonNode protocol = node.path("protocol");
        if (!protocol.isMissingNode()
                && !(protocol.isNull() && allowNull)
                && (!protocol.isTextual()
                        || (!ParamMapping.OPENAI.equals(protocol.asText())
                                && !ParamMapping.ANTHROPIC.equals(protocol.asText())))) {
            throw new IllegalArgumentException("param_mapping.protocol 仅允许精确的 openai/anthropic");
        }
    }

    /** model_catalog 结构：[{"model_id": "...", "upstream_model_id": "..."}]。 */
    public static void validateModelCatalog(JsonNode node) {
        if (node == null || !node.isArray()) {
            throw new IllegalArgumentException("model_catalog 必须是 JSON 数组");
        }
        Set<String> seen = new LinkedHashSet<>();
        for (JsonNode element : node) {
            validateCatalogEntry(element);
            String modelId = element.path("model_id").asText();
            if (!seen.add(modelId)) {
                throw new IllegalArgumentException("model_catalog.model_id 重复：" + modelId);
            }
        }
    }

    public static void validateCatalogEntry(JsonNode node) {
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("model_catalog 元素必须是 JSON 对象");
        }
        rejectUnknownFields(node, CATALOG_ENTRY_FIELDS, "model_catalog");
        JsonNode modelId = node.path("model_id");
        JsonNode upstreamId = node.path("upstream_model_id");
        if (!modelId.isTextual() || modelId.asText().isBlank()) {
            throw new IllegalArgumentException("model_catalog.model_id 必须是非空字符串");
        }
        if (!upstreamId.isTextual() || upstreamId.asText().isBlank()) {
            throw new IllegalArgumentException("model_catalog.upstream_model_id 必须是非空字符串");
        }
    }

    /** retry_policy 仅开放运行时已登记字段；缺省字段由记录构造补默认值。 */
    public static void validateRetryPolicy(JsonNode node) {
        validateRetryPolicy(node, false);
    }

    /** PATCH 显式 null 与字段省略同义，保留库中旧值。 */
    public static void validateRetryPolicyInput(JsonNode node) {
        validateRetryPolicy(node, true);
    }

    private static void validateRetryPolicy(JsonNode node, boolean allowNull) {
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("retry_policy 必须是 JSON 对象");
        }
        rejectUnknownFields(node, RETRY_POLICY_FIELDS, "retry_policy");
        for (Map.Entry<String, JsonNode> entry : node.properties()) {
            JsonNode value = entry.getValue();
            if (value.isNull() && allowNull) {
                continue;
            }
            if (!value.isInt() && !value.isLong()) {
                throw new IllegalArgumentException("retry_policy." + entry.getKey() + " 必须是整数");
            }
            long integer = value.longValue();
            if (integer < Integer.MIN_VALUE || integer > Integer.MAX_VALUE) {
                throw new IllegalArgumentException("retry_policy." + entry.getKey() + " 超出整数范围");
            }
        }
    }

    public static JsonNode writeRetryPolicy(RetryPolicy policy, ObjectMapper mapper) {
        return mapper.valueToTree(policy);
    }

    public static JsonNode writeParamMapping(ParamMapping mapping, ObjectMapper mapper) {
        return mapper.valueToTree(mapping);
    }

    public static JsonNode writeModelCatalog(List<CatalogEntry> catalog, ObjectMapper mapper) {
        return mapper.valueToTree(catalog);
    }

    /** PATCH 仅替换已提供的重试字段，其余字段原样保留库中 JSON。 */
    public static JsonNode mergeRetryPolicy(
            String storedJson, RetryPolicy patch, ObjectMapper mapper) {
        JsonNode patchNode = mapper.valueToTree(patch);
        validateRetryPolicy(patchNode);
        return mergeProvidedFields(storedJson, patchNode, mapper);
    }

    /** PATCH 仅替换已提供的映射字段；model_catalog 不走此合并路径。 */
    public static JsonNode mergeParamMapping(
            String storedJson, ParamMapping patch, ObjectMapper mapper) {
        JsonNode patchNode = mapper.valueToTree(patch);
        validateParamMappingInput(patchNode);
        return mergeProvidedFields(storedJson, patchNode, mapper);
    }

    private static JsonNode mergeProvidedFields(
            String storedJson, JsonNode patchNode, ObjectMapper mapper) {
        ObjectNode merged = storedObject(storedJson, mapper);
        for (Map.Entry<String, JsonNode> entry : patchNode.properties()) {
            if (!entry.getValue().isNull()) {
                merged.set(entry.getKey(), entry.getValue().deepCopy());
            }
        }
        return merged;
    }

    private static ObjectNode storedObject(String storedJson, ObjectMapper mapper) {
        try {
            JsonNode node = mapper.readTree(storedJson);
            if (node != null && node.isObject()) {
                return (ObjectNode) node.deepCopy();
            }
        } catch (Exception ignored) {
            // 损坏的旧 JSON 无可保留字段；从空对象开始应用本次已校验字段。
        }
        return mapper.createObjectNode();
    }

    /** 读取库中既有 JSON；非法值回落缺省，保持网关既有容错语义。 */
    public static RetryPolicy readRetryPolicy(String retryPolicyJson, ObjectMapper mapper) {
        try {
            JsonNode node = mapper.readTree(retryPolicyJson);
            if (node == null || !node.isObject()) {
                return new RetryPolicy(RetryPolicy.DEFAULT_MAX_RETRIES, RetryPolicy.DEFAULT_TIMEOUT_MS);
            }
            return new RetryPolicy(
                    integerOr(node.path("max_retries"), RetryPolicy.DEFAULT_MAX_RETRIES),
                    integerOr(node.path("timeout_ms"), RetryPolicy.DEFAULT_TIMEOUT_MS));
        } catch (Exception e) {
            return new RetryPolicy(RetryPolicy.DEFAULT_MAX_RETRIES, RetryPolicy.DEFAULT_TIMEOUT_MS);
        }
    }

    public static ParamMapping readParamMapping(JsonNode node, ObjectMapper mapper) {
        return mapper.treeToValue(node, ParamMapping.class).withDefaults();
    }

    /** 目录条目（平台模型 → 渠道上游模型）；兼容读取既有库中仅使用已登记字段的记录。 */
    public static List<CatalogEntry> readCatalog(String modelCatalogJson, ObjectMapper mapper) {
        try {
            JsonNode node = mapper.readTree(modelCatalogJson);
            List<CatalogEntry> entries = new ArrayList<>();
            if (node != null && node.isArray()) {
                for (JsonNode element : node) {
                    entries.add(new CatalogEntry(
                            textOrNull(element.path("model_id")),
                            textOrNull(element.path("upstream_model_id"))));
                }
            }
            return entries;
        } catch (Exception e) {
            return List.of();
        }
    }

    private static void rejectUnknownFields(JsonNode node, Set<String> allowed, String path) {
        for (String field : node.propertyNames()) {
            if (!allowed.contains(field)) {
                throw new IllegalArgumentException(path + " 含未登记字段：" + field);
            }
        }
    }

    private static int integerOr(JsonNode node, int fallback) {
        if ((!node.isInt() && !node.isLong())) {
            return fallback;
        }
        long value = node.longValue();
        return value < Integer.MIN_VALUE || value > Integer.MAX_VALUE ? fallback : (int) value;
    }

    private static String textOrNull(JsonNode node) {
        return node.isTextual() ? node.asText() : null;
    }
}
