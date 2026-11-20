package com.uwork.server.plan;

import com.uwork.server.admin.AdminAuditWriter;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.plan.PlanRepository.LimitRow;
import com.uwork.server.plan.PlanRepository.PlanRow;
import com.uwork.server.plan.PlanRepository.PlanVersionRow;
import com.uwork.server.shared.ShortId;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

/**
 * 套餐管理面（US-PLT-09/10 后端；§5.3 Q-1 裁定登记）：plan＋版本全要素＋限额键值行；
 * 状态流转 draft→published→retired；已发布/已售版本不可原地修改（显式 PLAN_VERSION_IMMUTABLE，
 * uq_plan_version 兜底）——差异由限额驱动，禁止代码分支（§5.3）。
 */
@Service
public class PlanAdminService {

    private static final Set<String> AUDIENCES = Set.of("personal", "organization", "trial");
    private static final Set<String> CYCLES = Set.of("one_time", "monthly", "yearly");

    /** 已登记消费者限额键（§5.3/§5.5.2-0 T06 消费面）与预留键（无消费者，不得展示为已生效）。 */
    private static final Set<String> CONSUMED_LIMIT_KEYS = Set.of("max_concurrent_runs");
    private static final Set<String> RESERVED_LIMIT_KEYS = Set.of("monthly_credit_limit");
    private static final String MODEL_LIMIT_PREFIX = "allowed_model:";
    private static final BigDecimal LIMIT_VALUE_MAX = new BigDecimal("999999999999");

    private final PlanRepository plans;
    private final AdminAuditWriter audit;
    private final org.springframework.transaction.support.TransactionTemplate tx;

    public PlanAdminService(
            PlanRepository plans,
            AdminAuditWriter audit,
            org.springframework.transaction.support.TransactionTemplate tx) {
        this.plans = plans;
        this.audit = audit;
        this.tx = tx;
    }

    public Map<String, Object> create(String code, String audience) {
        if (code == null || code.isBlank()) {
            throw new IllegalArgumentException("code 必填");
        }
        if (!AUDIENCES.contains(audience)) {
            throw new IllegalArgumentException("audience 仅允许 personal/organization/trial");
        }
        if (plans.listPlans(null).stream().anyMatch(p -> p.code().equals(code))) {
            throw new IllegalArgumentException("code 已存在：" + code);
        }
        PlanRow row = new PlanRow(ShortId.next(), code, audience, "draft");
        plans.insertPlan(row);
        audit.write(
                "admin.plan.created", "plan", row.id(), null,
                Map.of("code", code, "audience", audience));
        return planView(row);
    }

    public List<Map<String, Object>> list(String audience) {
        return plans.listPlans(audience).stream().map(this::planView).toList();
    }

    /** 建版本（全要素＋限额键值行）。同版本已存在：已发布/已退役→PLAN_VERSION_IMMUTABLE；草稿→400。 */
    public Map<String, Object> createVersion(
            String planId,
            JsonNode body) {
        PlanRow plan = requirePlan(planId);
        int version = body.path("version").asInt(0);
        if (version < 1) {
            throw new IllegalArgumentException("version 必填（正整数）");
        }
        if (plans.versionExists(planId, version)) {
            plans.findVersion(planId, version).ifPresent(existing -> {
                if ("draft".equals(existing.status())) {
                    throw new IllegalArgumentException(
                            "同版本草稿已存在（如需修改请删除重建草稿或递增版本）：" + version);
                }
                throw new ApiException(
                        ApiError.PLAN_VERSION_IMMUTABLE,
                        HttpStatus.CONFLICT,
                        "已发布/已售版本不可原地修改，只能新建版本（US-PLT-09）：" + planId + "@" + version);
            });
        }
        BigDecimal price = requireDecimal(body, "price");
        BigDecimal credits = requireDecimal(body, "credits_included");
        if (credits.signum() <= 0) {
            throw new IllegalArgumentException("credits_included 必须为正");
        }
        String cycle = body.path("billing_cycle").asString("one_time");
        if (!CYCLES.contains(cycle)) {
            throw new IllegalArgumentException("billing_cycle 仅允许 one_time/monthly/yearly");
        }
        PlanVersionRow row = new PlanVersionRow(
                ShortId.next(),
                planId,
                version,
                price,
                body.path("currency").asString("CNY"),
                cycle,
                credits,
                body.path("bonus_credits").asDecimal(BigDecimal.ZERO),
                body.path("validity_days").canConvertToInt() ? body.path("validity_days").asInt() : null,
                body.path("seat_count").canConvertToInt() ? body.path("seat_count").asInt() : null,
                "draft",
                null);
        // T10 发布-1：先完整校验所有限额行（键登记/长度/取值/重复），再单事务写版本＋限额＋审计——
        // 任一行失败无残留版本/限额/成功审计，相同版本可正确重试
        List<LimitRow> limits = new ArrayList<>();
        java.util.Set<String> seenKeys = new java.util.HashSet<>();
        JsonNode limitsNode = body.path("limits");
        if (limitsNode.isArray()) {
            for (JsonNode item : limitsNode) {
                String key = item.path("limit_key").asString(null);
                BigDecimal value = item.path("limit_value").asDecimal(null);
                if (key == null || key.isBlank()) {
                    throw new IllegalArgumentException("限额行须含 limit_key");
                }
                if (key.length() > 64) {
                    throw new IllegalArgumentException("limit_key 超长（≤64）：" + key);
                }
                boolean registered = CONSUMED_LIMIT_KEYS.contains(key)
                        || RESERVED_LIMIT_KEYS.contains(key)
                        || (key.startsWith(MODEL_LIMIT_PREFIX) && key.length() > MODEL_LIMIT_PREFIX.length());
                if (!registered) {
                    throw new IllegalArgumentException("限额键无已登记消费者：" + key);
                }
                if (value == null || value.signum() < 0 || value.compareTo(LIMIT_VALUE_MAX) > 0
                        || value.scale() > 4) {
                    throw new IllegalArgumentException("limit_value 非法（非负、≤4 位小数、<10^12）：" + value);
                }
                if (!seenKeys.add(key)) {
                    throw new IllegalArgumentException("限额键重复：" + key);
                }
                limits.add(new LimitRow(ShortId.next(), row.id(), key, value));
            }
        }
        tx.executeWithoutResult(status -> {
            plans.insertVersion(row);
            if (!limits.isEmpty()) {
                plans.insertLimits(row.id(), limits);
            }
            audit.write(
                    "admin.plan.version.created", "plan_version", planId + "@" + version, null,
                    Map.of("price", price, "credits_included", credits, "limit_rows", limits.size()));
        });
        return versionView(plan, plans.findVersion(planId, version).orElse(row));
    }

    /** 发布（T10 发布-2：合法前态 draft→published；CAS 影响行数判定，冲突＝PUBLISH_STATE_CONFLICT；
     * 版本状态/父实体状态/成功审计同事务，失败全回滚）。 */
    public Map<String, Object> publish(String planId, int version) {
        PlanRow plan = requirePlan(planId);
        PlanVersionRow row = requireVersion(planId, version);
        return tx.execute(status -> {
            int updated = plans.casVersionStatus(planId, version, "draft", "published");
            if (updated == 0) {
                // 并发/重复/已退役：唯一合法成功转换，其余按已登记冲突码拒绝
                throw new ApiException(
                        ApiError.PUBLISH_STATE_CONFLICT,
                        org.springframework.http.HttpStatus.CONFLICT,
                        "发布状态冲突（合法前态 draft→published）：" + planId + "@" + version
                                + "，当前 " + row.status());
            }
            if ("draft".equals(plan.status())) {
                plans.casPlanStatus(planId, "draft", "published");
            }
            audit.write(
                    "admin.plan.version.published", "plan_version", planId + "@" + version,
                    Map.of("status", row.status()), Map.of("status", "published"));
            return versionView(plan, requireVersion(planId, version));
        });
    }

    /** 退役（T10：合法前态 draft/published→retired；retired 终态不可再转；CAS＋同事务审计）。 */
    public Map<String, Object> retireVersion(String planId, int version) {
        PlanRow plan = requirePlan(planId);
        PlanVersionRow row = requireVersion(planId, version);
        return tx.execute(status -> {
            int updated = plans.casVersionStatusMulti(planId, version,
                    java.util.List.of("draft", "published"), "retired");
            if (updated == 0) {
                throw new ApiException(
                        ApiError.PUBLISH_STATE_CONFLICT,
                        org.springframework.http.HttpStatus.CONFLICT,
                        "退役状态冲突（retired 为终态）：" + planId + "@" + version);
            }
            audit.write(
                    "admin.plan.version.retired", "plan_version", planId + "@" + version,
                    Map.of("status", row.status()), Map.of("status", "retired"));
            return versionView(plan, requireVersion(planId, version));
        });
    }

    /** 套餐下架（全部版本不可再见）。 */
    public Map<String, Object> retirePlan(String planId) {
        PlanRow row = requirePlan(planId);
        tx.executeWithoutResult(status -> {
            plans.casPlanStatusMulti(planId, java.util.List.of("draft", "published"), "retired");
            for (PlanVersionRow version : plans.listVersions(planId)) {
                if (!"retired".equals(version.status())) {
                    plans.casVersionStatusMulti(planId, version.version(),
                            java.util.List.of("draft", "published"), "retired");
                }
            }
            audit.write(
                    "admin.plan.retired", "plan", planId, Map.of("status", row.status()),
                    Map.of("status", "retired"));
        });
        return planView(requirePlan(planId));
    }

    public PlanRow requirePlan(String planId) {
        return plans.findPlan(planId)
                .orElseThrow(() -> new IllegalArgumentException("套餐不存在：" + planId));
    }

    public PlanVersionRow requireVersion(String planId, int version) {
        return plans.findVersion(planId, version)
                .orElseThrow(() -> new IllegalArgumentException(
                        "套餐版本不存在：" + planId + "@" + version));
    }

    private Map<String, Object> planView(PlanRow plan) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("plan_id", plan.id());
        view.put("code", plan.code());
        view.put("audience", plan.audience());
        view.put("status", plan.status());
        view.put("versions", plans.listVersions(plan.id()).stream()
                .map(version -> versionView(plan, version)).toList());
        return view;
    }

    private Map<String, Object> versionView(PlanRow plan, PlanVersionRow version) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("plan_id", plan.id());
        view.put("version", version.version());
        view.put("price", version.price());
        view.put("currency", version.currency());
        view.put("billing_cycle", version.billingCycle());
        view.put("credits_included", version.creditsIncluded());
        view.put("bonus_credits", version.bonusCredits());
        view.put("validity_days", version.validityDays());
        view.put("seat_count", version.seatCount());
        view.put("status", version.status());
        view.put("published_at", version.publishedAt() == null ? null : version.publishedAt().toInstant());
        // T10：预留键（无已登记消费者）不得展示为已生效——effective=false
        view.put("limits", plans.listLimits(version.id()).stream()
                .map(limit -> {
                    String key = limit.limitKey();
                    boolean effective = CONSUMED_LIMIT_KEYS.contains(key)
                            || key.startsWith(MODEL_LIMIT_PREFIX);
                    return Map.of(
                            "limit_key", (Object) key,
                            "limit_value", (Object) limit.limitValue(),
                            "effective", (Object) effective);
                })
                .toList());
        return view;
    }

    private static BigDecimal requireDecimal(JsonNode body, String field) {
        BigDecimal value = body.path(field).asDecimal(null);
        if (value == null || value.signum() < 0) {
            throw new IllegalArgumentException(field + " 必填且非负");
        }
        return value;
    }
}
