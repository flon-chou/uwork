package com.uwork.server.billing;

import java.util.ArrayList;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 规则求值（§5.3 求值顺序：platform_default → plan_version.limits → organization_policy → member_quota；
 * 更严格者胜）。rules_version：1=平台默认，2=含套餐限额/组织策略。
 * 套餐限额键值行（阶段 3 T8）：数值键 max_concurrent_runs / monthly_credit_limit 直读；
 * 模型集＝每模型一行 limit_key='allowed_model:<model_id>'（DDL limit_value 为 DECIMAL，集合以键承载；
 * 无该类行＝不收窄＝全部公开模型，§5.3「个人=全部公开模型」）。
 */
@Service
public class RulesResolver {

    public static final String MODEL_LIMIT_PREFIX = "allowed_model:";

    public record ResolvedRules(int version, String snapshotJson) {}

    private final JdbcTemplate jdbc;

    public RulesResolver(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** 个人主体：平台默认＋活跃订阅的套餐限额（体验套餐同链；§5.3）。 */
    public ResolvedRules resolveForAccount(String accountId) {
        List<String[]> limits = planLimitsForAccount(accountId);
        if (limits.isEmpty()) {
            return new ResolvedRules(1, platformDefaultJson(null, null));
        }
        String maxConcurrent = limitValue(limits, "max_concurrent_runs");
        String allowedModels = allowedModelsJson(limits);
        return new ResolvedRules(2, platformDefaultJson(maxConcurrent, allowedModels));
    }

    /** 组织主体：有组织策略行则并入快照（更严格者胜——本阶段仅模型白名单与并发位）。 */
    public ResolvedRules resolveForOrganization(String organizationId, String modelId) {
        String allowedModels = findAllowedModels(organizationId);
        boolean hasPolicy = allowedModels != null;
        return new ResolvedRules(
                hasPolicy ? 2 : 1, platformDefaultJson(null, allowedModels));
    }

    /** 套餐模型集校验（个人主体预检；无集合行＝全放行）。 */
    public void requirePlanModelAllowed(String accountId, String modelId) {
        String allowed = allowedModelsJson(planLimitsForAccount(accountId));
        if (allowed == null) {
            return;
        }
        boolean ok = false;
        try {
            tools.jackson.databind.JsonNode node =
                    new tools.jackson.databind.ObjectMapper().readTree(allowed);
            if (node.isArray()) {
                for (tools.jackson.databind.JsonNode entry : node) {
                    if (modelId.equals(entry.asText())) {
                        ok = true;
                        break;
                    }
                }
            }
        } catch (Exception e) {
            ok = false;
        }
        if (!ok) {
            throw new IllegalArgumentException("模型不在套餐模型集内：" + modelId);
        }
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

    private List<String[]> planLimitsForAccount(String accountId) {
        return jdbc.query(
                "SELECT l.limit_key, l.limit_value FROM business_plan_version_limit l"
                        + " JOIN business_plan_version v ON v.id = l.plan_version_id"
                        + " JOIN business_subscription s ON s.plan_version_id = v.id"
                        + " WHERE s.owner_type = 'account' AND s.owner_id = ? AND s.status = 'active'",
                (rs, i) -> new String[] {rs.getString(1), rs.getBigDecimal(2).toPlainString()},
                accountId);
    }

    private static String limitValue(List<String[]> limits, String key) {
        for (String[] limit : limits) {
            if (limit[0].equals(key)) {
                return limit[1];
            }
        }
        return null;
    }

    /** allowed_model:<id> 键集合 → JSON 数组；无该类键返回 null（不收窄）。 */
    private static String allowedModelsJson(List<String[]> limits) {
        List<String> models = new ArrayList<>();
        for (String[] limit : limits) {
            if (limit[0].startsWith(MODEL_LIMIT_PREFIX)) {
                models.add(limit[0].substring(MODEL_LIMIT_PREFIX.length()));
            }
        }
        if (models.isEmpty()) {
            return null;
        }
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < models.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append('"').append(models.get(i)).append('"');
        }
        return sb.append(']').toString();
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

    private static String platformDefaultJson(String maxConcurrentOverride, String allowedModelsOverride) {
        boolean hasOverrides = maxConcurrentOverride != null || allowedModelsOverride != null;
        StringBuilder sb = new StringBuilder("{");
        sb.append("\"source\":\"").append(hasOverrides ? "platform_default+plan_limits" : "platform_default")
                .append('"');
        sb.append(",\"retry_billable\":false");
        sb.append(",\"max_concurrent_runs\":")
                .append(maxConcurrentOverride == null ? "null" : maxConcurrentOverride);
        if (allowedModelsOverride != null) {
            sb.append(",\"allowed_model_ids\":").append(allowedModelsOverride);
        }
        return sb.append('}').toString();
    }
}
