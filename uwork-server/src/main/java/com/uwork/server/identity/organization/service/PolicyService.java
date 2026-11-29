package com.uwork.server.identity.organization.service;

import com.uwork.server.commerce.billing.service.RulesResolver;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.audit.AuditService;
import com.uwork.server.common.SessionPrincipal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import cn.hutool.json.JSONUtil;
import tools.jackson.databind.JsonNode;

/**
 * 组织策略配置面（计划 T06；US-ENT-09/10/11；§5.3/§3.12.3）：能力/模型白名单、自定义能力开关、
 * 并发上限；max_effort_level/max_window_ratio 为 D-13 预留位不受理。变更写审计前后值，
 * 下一轮生效（rules_version 快照不热更——在途轮照旧快照收尾，新调用按当前策略逐调用复验）。
 * 求值半边复用 RulesResolver（更严格者胜），不建第二引擎。
 */
@Service
public class PolicyService {

    private final JdbcTemplate jdbc;
    private final OrgAccess access;
    private final AuditService audit;

    public PolicyService(JdbcTemplate jdbc, OrgAccess access, AuditService audit) {
        this.jdbc = jdbc;
        this.access = access;
        this.audit = audit;
    }

    /** GET /api/v1/organizations/{id}/policy（owner/admin；member 不可读——授权集经 /me/organization）。 */
    public Map<String, Object> get(SessionPrincipal actor, String organizationId) {
        access.requireManager(actor, organizationId);
        return currentPolicy(organizationId);
    }

    /** PUT /api/v1/organizations/{id}/policy：字段级更新（缺省保持现值）；审计前后值。 */
    public Map<String, Object> update(SessionPrincipal actor, String organizationId, JsonNode patch) {
        access.requireManager(actor, organizationId);
        Map<String, Object> before = currentPolicy(organizationId);
        Map<String, Object> after = new LinkedHashMap<>(before);
        for (String field : List.of(
                "allowed_capability_ids", "allowed_model_ids", "custom_capability_disabled",
                "max_concurrent_runs")) {
            applyPatch(after, patch, field);
        }
        // 预留位不受理（D-13：思考档位/窗口上限不启用）
        for (String reserved : List.of("max_effort_level", "max_window_ratio")) {
            if (!patch.path(reserved).isMissingNode()) {
                throw invalid("字段为预留位不受理：" + reserved);
            }
        }
        validate(after);
        jdbc.update(
                "INSERT INTO business_organization_policy (organization_id,"
                        + " allowed_capability_ids, allowed_model_ids, custom_capability_disabled,"
                        + " max_concurrent_runs) VALUES (?, ?, ?, ?, ?)"
                        + " ON DUPLICATE KEY UPDATE allowed_capability_ids ="
                        + " VALUES(allowed_capability_ids), allowed_model_ids ="
                        + " VALUES(allowed_model_ids), custom_capability_disabled ="
                        + " VALUES(custom_capability_disabled), max_concurrent_runs ="
                        + " VALUES(max_concurrent_runs)",
                organizationId,
                jsonOrNull(after.get("allowed_capability_ids")),
                jsonOrNull(after.get("allowed_model_ids")),
                after.get("custom_capability_disabled"),
                after.get("max_concurrent_runs"));
        audit.append(
                "policy.update",
                actor.accountId(),
                null,
                Map.of(
                        "organization_id", organizationId,
                        "before", before,
                        "after", after));
        return after;
    }

    // ===== 内部装配 =====

    private Map<String, Object> currentPolicy(String organizationId) {
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT allowed_capability_ids, allowed_model_ids,"
                                + " custom_capability_disabled, max_concurrent_runs,"
                                + " max_effort_level, max_window_ratio FROM"
                                + " business_organization_policy WHERE organization_id = ?",
                        organizationId);
        Map<String, Object> policy = new LinkedHashMap<>();
        if (rows.isEmpty()) {
            policy.put("allowed_capability_ids", null);
            policy.put("allowed_model_ids", null);
            policy.put("custom_capability_disabled", false);
            policy.put("max_concurrent_runs", null);
            return policy;
        }
        Map<String, Object> row = rows.get(0);
        policy.put("allowed_capability_ids", parseArray(row.get("allowed_capability_ids")));
        policy.put("allowed_model_ids", parseArray(row.get("allowed_model_ids")));
        policy.put(
                "custom_capability_disabled",
                Boolean.TRUE.equals(row.get("custom_capability_disabled"))
                        || (row.get("custom_capability_disabled") instanceof Number n
                                && n.intValue() != 0));
        policy.put("max_concurrent_runs", row.get("max_concurrent_runs"));
        return policy;
    }

    private void applyPatch(Map<String, Object> after, JsonNode patch, String field) {
        JsonNode node = patch.path(field);
        if (node.isMissingNode()) {
            return; // 缺省保持现值
        }
        if (node.isNull()) {
            after.put(field, null);
            return;
        }
        switch (field) {
            case "allowed_capability_ids", "allowed_model_ids" -> {
                if (!node.isArray()) {
                    throw invalid(field + " 须为字符串数组或 null");
                }
                List<String> values = new java.util.ArrayList<>();
                for (JsonNode entry : node) {
                    if (!entry.isTextual()) {
                        throw invalid(field + " 数组元素须为字符串");
                    }
                    String element = entry.asString();
                    // 载荷字符集校验（P-10 同源口径；整改 F-11）：引号/控制字符不入库
                    for (int i = 0; i < element.length(); i++) {
                        char c = element.charAt(i);
                        if (c == '"' || Character.isISOControl(c) || c == 0x7F) {
                            throw invalid(field + " 元素含非法字符（引号/控制字符）");
                        }
                    }
                    values.add(element);
                }
                after.put(field, values);
            }
            case "custom_capability_disabled" -> {
                if (!node.isBoolean()) {
                    throw invalid("custom_capability_disabled 须为布尔值");
                }
                after.put(field, node.asBoolean());
            }
            case "max_concurrent_runs" -> {
                if (!node.isNumber() || !node.isIntegralNumber()) {
                    throw invalid("max_concurrent_runs 须为正整数或 null");
                }
                after.put(field, node.asInt());
            }
            default -> throw invalid("未知字段：" + field);
        }
    }

    private void validate(Map<String, Object> after) {
        Object concurrency = after.get("max_concurrent_runs");
        if (concurrency instanceof Number number && number.intValue() <= 0) {
            throw invalid("max_concurrent_runs 须为正整数（0/负数非法，§5.5.2-0）");
        }
    }

    private List<String> parseArray(Object json) {
        if (json == null) {
            return null;
        }
        try {
            JsonNode node = new tools.jackson.databind.ObjectMapper().readTree(String.valueOf(json));
            if (!node.isArray()) {
                return null;
            }
            List<String> values = new java.util.ArrayList<>();
            for (JsonNode entry : node) {
                values.add(entry.asString());
            }
            return values;
        } catch (Exception e) {
            return null;
        }
    }

    /** 列表序列化统一 Hutool JSONUtil（转义控制字符/引号——整改 F-11：不再手拼 JSON）。 */
    private String jsonOrNull(Object value) {
        if (value == null) {
            return null;
        }
        if (value instanceof List<?>) {
            return JSONUtil.toJsonStr(value);
        }
        return String.valueOf(value);
    }

    private ApiException invalid(String message) {
        return new ApiException(ApiError.ORG_POLICY_INVALID, HttpStatus.BAD_REQUEST, message);
    }
}
