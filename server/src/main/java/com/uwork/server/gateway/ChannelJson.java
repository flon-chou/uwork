package com.uwork.server.gateway;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 渠道 param_mapping / model_catalog / retry_policy 的 JSON 结构校验与读取（软件设计 §6.5.3：映射是数据非代码）。 */
public final class ChannelJson {

    private ChannelJson() {}

    /**
     * param_mapping 结构：{"passthrough_fields": ["model", ...], "rename": {"from": "to"}}。
     * passthrough_fields＝该渠道允许透传的顶层请求字段白名单（§6.5.3-③ 未登记字段显式拒绝）；rename 可选。
     */
    public static void validateParamMapping(JsonNode node) {
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("param_mapping 必须是 JSON 对象");
        }
        JsonNode fields = node.path("passthrough_fields");
        if (!fields.isArray() || fields.isEmpty()) {
            throw new IllegalArgumentException("param_mapping 缺少非空 passthrough_fields 数组");
        }
        for (JsonNode field : fields) {
            if (!field.isTextual() || field.asText().isBlank()) {
                throw new IllegalArgumentException("passthrough_fields 元素必须是非空字符串");
            }
        }
        JsonNode rename = node.path("rename");
        if (!rename.isMissingNode() && !rename.isObject()) {
            throw new IllegalArgumentException("param_mapping.rename 必须是 JSON 对象");
        }
    }

    /** model_catalog 结构：[{"model_id": "...", "upstream_model_id": "..."}]（平台统一目录承载，§6.5.1/P-3）。 */
    public static void validateModelCatalog(JsonNode node) {
        if (node == null || !node.isArray()) {
            throw new IllegalArgumentException("model_catalog 必须是 JSON 数组");
        }
        Set<String> seen = new LinkedHashSet<>();
        for (JsonNode element : node) {
            if (!element.isObject()) {
                throw new IllegalArgumentException("model_catalog 元素必须是 JSON 对象");
            }
            JsonNode modelId = element.path("model_id");
            JsonNode upstreamId = element.path("upstream_model_id");
            if (!modelId.isTextual() || modelId.asText().isBlank()) {
                throw new IllegalArgumentException("model_catalog.model_id 必须是非空字符串");
            }
            if (!upstreamId.isTextual() || upstreamId.asText().isBlank()) {
                throw new IllegalArgumentException("model_catalog.upstream_model_id 必须是非空字符串");
            }
            if (!seen.add(modelId.asText())) {
                throw new IllegalArgumentException("model_catalog.model_id 重复：" + modelId.asText());
            }
        }
    }

    /** retry_policy 结构：{"max_retries": N, "timeout_ms": N}（消费在 Task 9 重试语义）。 */
    public static void validateRetryPolicy(JsonNode node) {
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("retry_policy 必须是 JSON 对象");
        }
        for (Map.Entry<String, JsonNode> entry : node.properties()) {
            JsonNode value = entry.getValue();
            if (!value.isInt() && !value.isLong()) {
                throw new IllegalArgumentException("retry_policy." + entry.getKey() + " 必须是整数");
            }
        }
    }

    /** 目录条目（平台模型 → 渠道上游模型）。 */
    public record CatalogEntry(String modelId, String upstreamModelId) {}

    public static List<CatalogEntry> readCatalog(String modelCatalogJson, ObjectMapper mapper) {
        try {
            JsonNode node = mapper.readTree(modelCatalogJson);
            List<CatalogEntry> entries = new ArrayList<>();
            if (node != null && node.isArray()) {
                for (JsonNode element : node) {
                    entries.add(new CatalogEntry(
                            element.path("model_id").asText(null),
                            element.path("upstream_model_id").asText(null)));
                }
            }
            return entries;
        } catch (Exception e) {
            return List.of();
        }
    }
}
