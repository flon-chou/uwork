package com.uwork.server.billing;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 规则求值（§5.3 求值顺序：platform_default → plan_version.limits → organization_policy → member_quota；
 * P-10：无套餐/无策略数据回落平台默认，本阶段套餐面缺席）。rules_version：1=平台默认，2=含组织策略。
 */
@Service
public class RulesResolver {

    public record ResolvedRules(int version, String snapshotJson) {}

    private final JdbcTemplate jdbc;

    public RulesResolver(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public ResolvedRules resolveForAccount() {
        return new ResolvedRules(1, platformDefaultJson(null));
    }

    /** 组织主体：有组织策略行则并入快照（更严格者胜——本阶段仅模型白名单与并发位）。 */
    public ResolvedRules resolveForOrganization(String organizationId, String modelId) {
        String allowedModels = findAllowedModels(organizationId);
        boolean hasPolicy = allowedModels != null;
        return new ResolvedRules(hasPolicy ? 2 : 1, platformDefaultJson(allowedModels));
    }

    private String findAllowedModels(String organizationId) {
        return jdbc.query(
                        "SELECT allowed_model_ids FROM business_organization_policy"
                                + " WHERE organization_id = ?",
                        (rs, i) -> rs.getString(1),
                        organizationId)
                .stream()
                .findFirst()
                .orElse(null);
    }

    /** 模型许可校验：组织白名单未配置＝全放行；配置则须含 model_id。 */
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

    private static String platformDefaultJson(String allowedModelsOverride) {
        StringBuilder sb = new StringBuilder("{");
        sb.append("\"source\":\"platform_default\",");
        sb.append("\"retry_billable\":false,");
        sb.append("\"max_concurrent_runs\":null");
        if (allowedModelsOverride != null) {
            sb.append(",\"allowed_model_ids\":").append(allowedModelsOverride);
        }
        return sb.append('}').toString();
    }
}
