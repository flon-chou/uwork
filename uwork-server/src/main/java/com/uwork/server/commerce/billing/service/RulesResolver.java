package com.uwork.server.commerce.billing.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/** 规则求值：个人并发固定平台默认；组织以订阅快照席位为基础，仅组织策略可收窄。 */
@Service
public class RulesResolver {

    public static final int PERSONAL_DEFAULT_MAX_CONCURRENT_RUNS = 2;

    public record ResolvedRules(int version, String snapshotJson) {}

    private final JdbcTemplate jdbc;

    public RulesResolver(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public int effectiveMaxConcurrentRunsForAccount(String accountId) {
        return PERSONAL_DEFAULT_MAX_CONCURRENT_RUNS;
    }

    public int effectiveMaxConcurrentRunsForOrganization(String organizationId) {
        Integer seats = jdbc.queryForObject(
                "SELECT COALESCE(SUM(ps.seat_count), 0) FROM business_subscription s"
                        + " JOIN business_plan_snapshot ps ON ps.id = s.plan_snapshot_id"
                        + " WHERE s.owner_type = 'organization' AND s.owner_id = ?"
                        + " AND s.status = 'active'",
                Integer.class,
                organizationId);
        int base = seats == null ? 0 : seats;
        if (base <= 0) {
            throw notReady();
        }
        Integer policyValue = orgPolicyConcurrency(organizationId);
        return policyValue == null ? base : Math.min(base, policyValue);
    }

    private Integer orgPolicyConcurrency(String organizationId) {
        List<Integer> rows = jdbc.query(
                "SELECT max_concurrent_runs FROM business_organization_policy WHERE organization_id = ?",
                (rs, i) -> {
                    int value = rs.getInt(1);
                    return rs.wasNull() ? null : value;
                },
                organizationId);
        Integer value = rows.stream().filter(java.util.Objects::nonNull).findFirst().orElse(null);
        if (value == null) {
            return null;
        }
        if (value <= 0) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, "组织并发策略非法：" + value);
        }
        return value;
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
        sb.append(",\"max_concurrent_runs\":null");
        if (allowedModelsOverride != null) {
            sb.append(",\"allowed_model_ids\":").append(allowedModelsOverride);
        }
        return sb.append('}').toString();
    }
}
