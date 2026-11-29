package com.uwork.server.modelgateway.adapter.dto;

import java.util.Set;
import tools.jackson.databind.JsonNode;

/** 管理请求 DTO 的严格字段与字符串类型校验。 */
public final class StrictDtoFields {

    private StrictDtoFields() {}

    public static void validate(JsonNode node, Set<String> allowed) {
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("请求体必须是 JSON 对象");
        }
        for (String field : node.propertyNames()) {
            if (!allowed.contains(field)) {
                throw new IllegalArgumentException("请求含未登记字段：" + field);
            }
        }
    }

    public static String text(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (value.isMissingNode() || value.isNull()) {
            return null;
        }
        if (!value.isTextual()) {
            throw new IllegalArgumentException(field + " 必须是字符串");
        }
        return value.asText();
    }
}
