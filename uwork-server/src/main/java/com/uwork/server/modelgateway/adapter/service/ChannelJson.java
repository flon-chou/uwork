package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** model_catalog 的 JSON 结构校验与强类型转换。 */
public final class ChannelJson {

    private static final Set<String> CATALOG_ENTRY_FIELDS = Set.of("model_id", "upstream_model_id");

    private ChannelJson() {}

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

    public static JsonNode writeModelCatalog(List<CatalogEntry> catalog, ObjectMapper mapper) {
        return mapper.valueToTree(catalog);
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

    private static String textOrNull(JsonNode node) {
        return node.isTextual() ? node.asText() : null;
    }
}
