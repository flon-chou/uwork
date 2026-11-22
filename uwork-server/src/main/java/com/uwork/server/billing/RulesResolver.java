package com.uwork.server.billing;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import java.util.ArrayList;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 规则求值（§5.3 求值顺序：platform_default → plan_version.limits → organization_policy → member_quota；
 * 更严格者胜）。rules_version：1=平台默认，2=含套餐限额/组织策略。
 * 套餐限额键值行（阶段 3 T8）：数值键 max_concurrent_runs / monthly_credit_limit 直读；
 * 模型集＝每模型一行 limit_key='allowed_model:<model_id>'（DDL limit_value 为 DECIMAL，集合以键承载；
 * 无该类行＝不收窄＝全部公开模型，§5.3「个人=全部公开模型」）。
 * T06（F17 有写无执行）：max_concurrent_runs 落地执行——顶层执行准入计数按有效值求值：
 * 个人默认 2（套餐键仅可收窄）；组织默认＝有效订阅席位（系数 1）或套餐限额，组织策略仅可再收窄；
 * null＝继承，0/负数＝非法配置（GATEWAY_PARAM_REJECTED）；组织缺有效订阅/席位＝资格未就绪
 * （ORG_ENTITLEMENT_NOT_READY）。值为 T01 登记的初始业务基线，非实测容量结论。
 */
@Service
public class RulesResolver {

    public static final String MODEL_LIMIT_PREFIX = "allowed_model:";

    /** 个人顶层并发平台默认（§5.5.2-0：设计「1–2」上界，避免额外串行化）。 */
    public static final int PERSONAL_DEFAULT_MAX_CONCURRENT_RUNS = 2;

    public record ResolvedRules(int version, String snapshotJson) {}

    private final JdbcTemplate jdbc;

    public RulesResolver(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** 个人顶层并发有效值：平台默认 2；套餐限额键存在则仅可收窄（取更小）；0/负数非法拒绝。 */
    public int effectiveMaxConcurrentRunsForAccount(String accountId) {
        List<String[]> limits = planLimitsForAccount(accountId);
        String planValue = limitValue(limits, "max_concurrent_runs");
        if (planValue == null) {
            return PERSONAL_DEFAULT_MAX_CONCURRENT_RUNS;
        }
        int value = requirePositive(planValue, "套餐并发限额非法");
        return Math.min(PERSONAL_DEFAULT_MAX_CONCURRENT_RUNS, value);
    }

    /**
     * 组织顶层并发有效值：基础值＝有效订阅的套餐限额键（无键则席位，系数 1，一席一个）；
     * 组织策略键存在则仅可再收窄。缺有效组织订阅或席位 → ORG_ENTITLEMENT_NOT_READY；
     * 任一层配置 0/负数 → GATEWAY_PARAM_REJECTED。
     */
    public int effectiveMaxConcurrentRunsForOrganization(String organizationId) {
        int base = orgBaseConcurrency(organizationId);
        Integer policyValue = orgPolicyConcurrency(organizationId);
        return policyValue == null ? base : Math.min(base, policyValue);
    }

    private int orgBaseConcurrency(String organizationId) {
        List<String> rows = jdbc.query(
                "SELECT l.limit_value, v.seat_count FROM business_subscription s"
                        + " JOIN business_plan_version v ON v.id = s.plan_version_id"
                        + " LEFT JOIN business_plan_version_limit l ON l.plan_version_id = v.id"
                        + " AND l.limit_key = 'max_concurrent_runs'"
                        + " WHERE s.owner_type = 'organization' AND s.owner_id = ? AND s.status = 'active'",
                (rs, i) -> rs.getString(1) != null
                        ? "limit:" + rs.getBigDecimal(1).toPlainString()
                        : (rs.getObject(2) == null ? "none" : "seats:" + rs.getInt(2)),
                organizationId);
        String first = rows.stream().findFirst().orElse("none");
        if (first.startsWith("limit:")) {
            return requirePositive(first.substring("limit:".length()), "套餐并发限额非法");
        }
        if (first.startsWith("seats:")) {
            int seats = Integer.parseInt(first.substring("seats:".length()));
            if (seats <= 0) {
                throw notReady();
            }
            return seats;
        }
        // 缺有效订阅或订阅计划未配席位/限额
        throw notReady();
    }

    private Integer orgPolicyConcurrency(String organizationId) {
        List<Integer> rows = jdbc.query(
                "SELECT max_concurrent_runs FROM business_organization_policy WHERE organization_id = ?",
                (rs, i) -> {
                    int value = rs.getInt(1);
                    return rs.wasNull() ? null : value; // wasNull 须在读取后调用（T06 复验暴露）
                },
                organizationId);
        Integer value = rows.stream().filter(java.util.Objects::nonNull).findFirst().orElse(null);
        if (value == null) {
            return null; // 策略缺省＝继承（§5.5.2-0），不表示 0
        }
        if (value <= 0) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, "组织并发策略非法：" + value);
        }
        return value;
    }

    /** 0/负数＝非法配置（§5.5.2-0：不表示无限；复用 GATEWAY_PARAM_REJECTED）。 */
    private static int requirePositive(String raw, String message) {
        try {
            int value = new java.math.BigDecimal(raw).intValueExact();
            if (value <= 0) {
                throw new ApiException(
                        ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, message + "：" + raw);
            }
            return value;
        } catch (ArithmeticException | NumberFormatException e) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, message + "：" + raw);
        }
    }

    private static ApiException notReady() {
        return new ApiException(
                ApiError.ORG_ENTITLEMENT_NOT_READY,
                HttpStatus.CONFLICT,
                "组织缺有效订阅或席位，执行资格未就绪");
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
        // 行存在但 allowed_model_ids 为 NULL（仅配并发等键值）时映射出 null——过滤后再取首行，
        // 否则 Optional.of(null) 抛 NPE（T06 守卫-6 组织策略缺省求值时暴露）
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
