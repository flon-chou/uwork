package com.uwork.server.commerce.billing.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/** 规则求值：组织执行资格与模型白名单；顶层执行不设并发上限（2026-12-28 移除）。 */
@Service
public class RulesResolver {

    public record ResolvedRules(int version, String snapshotJson) {}

    private final JdbcTemplate jdbc;

    public RulesResolver(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** 组织执行资格：须有有效组织订阅且有效席位合计 > 0（不涉及并发名额）。 */
    public void requireOrganizationEntitlement(String organizationId) {
        Integer seats = jdbc.queryForObject(
                "SELECT COALESCE(SUM(ps.seat_count), 0) FROM business_subscription s"
                        + " JOIN business_plan_snapshot ps ON ps.id = s.plan_snapshot_id"
                        + " WHERE s.owner_type = 'organization' AND s.owner_id = ?"
                        + " AND s.status = 'active'",
                Integer.class,
                organizationId);
        if (seats == null || seats <= 0) {
            throw notReady();
        }
    }

    private static ApiException notReady() {
        return new ApiException(
                ApiError.ORG_ENTITLEMENT_NOT_READY,
                HttpStatus.CONFLICT,
                "组织缺有效订阅或席位，执行资格未就绪");
    }

    public ResolvedRules resolveForAccount(String accountId) {
        return new ResolvedRules(1, platformDefaultJson(null));
    }

    public ResolvedRules resolveForOrganization(String organizationId, String modelId) {
        String allowedModels = findAllowedModels(organizationId);
        return new ResolvedRules(
                allowedModels == null ? 1 : 2,
                platformDefaultJson(allowedModels));
    }

    public void requireModelAllowed(String organizationId, String modelId) {
        String allowedModels = findAllowedModels(organizationId);
        if (allowedModels == null || allowedModels.isBlank()) {
            return;
        }
        boolean allowed = false;
        try {
            tools.jackson.databind.JsonNode node = new tools.jackson.databind.ObjectMapper().readTree(allowedModels);
            if (node.isArray()) {
                for (tools.jackson.databind.JsonNode entry : node) {
                    if (modelId.equals(entry.asText())) {
                        allowed = true;
                        break;
                    }
                }
            }
        } catch (Exception e) {
            allowed = false;
        }
        if (!allowed) {
            throw new IllegalArgumentException("模型不在组织白名单：" + modelId);
        }
    }

    private String findAllowedModels(String organizationId) {
        return jdbc.query(
                        "SELECT allowed_model_ids FROM business_organization_policy"
                                + " WHERE organization_id = ?",
                        (rs, i) -> rs.getString(1),
                        organizationId)
                .stream()
                .filter(java.util.Objects::nonNull)
                .findFirst()
                .orElse(null);
    }

    private static String platformDefaultJson(String allowedModelsOverride) {
        boolean hasPolicy = allowedModelsOverride != null;
        StringBuilder sb = new StringBuilder("{");
        sb.append("\"source\":\"").append(hasPolicy ? "platform_default+organization_policy" : "platform_default")
                .append('"');
        sb.append(",\"retry_billable\":false");
        if (allowedModelsOverride != null) {
            sb.append(",\"allowed_model_ids\":").append(allowedModelsOverride);
        }
        return sb.append('}').toString();
    }
}
