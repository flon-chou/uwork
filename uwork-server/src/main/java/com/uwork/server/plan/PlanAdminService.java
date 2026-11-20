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

    private final PlanRepository plans;
    private final AdminAuditWriter audit;

    public PlanAdminService(PlanRepository plans, AdminAuditWriter audit) {
        this.plans = plans;
        this.audit = audit;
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
        plans.insertVersion(row);
        List<LimitRow> limits = new ArrayList<>();
        JsonNode limitsNode = body.path("limits");
        if (limitsNode.isArray()) {
            for (JsonNode item : limitsNode) {
                String key = item.path("limit_key").asString(null);
                BigDecimal value = item.path("limit_value").asDecimal(null);
                if (key == null || key.isBlank() || value == null) {
                    throw new IllegalArgumentException("限额行须含 limit_key 与 limit_value");
                }
                limits.add(new LimitRow(ShortId.next(), row.id(), key, value));
            }
        }
        if (!limits.isEmpty()) {
            plans.insertLimits(row.id(), limits);
        }
        audit.write(
                "admin.plan.version.created", "plan_version", planId + "@" + version, null,
                Map.of("price", price, "credits_included", credits, "limit_rows", limits.size()));
        return versionView(plan, plans.findVersion(planId, version).orElse(row));
    }

    public Map<String, Object> publish(String planId, int version) {
        PlanRow plan = requirePlan(planId);
        PlanVersionRow row = requireVersion(planId, version);
        if ("published".equals(row.status())) {
            throw new ApiException(
                    ApiError.PLAN_VERSION_IMMUTABLE,
                    HttpStatus.CONFLICT,
                    "版本已在发布，重复发布被拒：" + planId + "@" + version);
        }
        plans.updateVersionStatus(planId, version, "published");
        if ("draft".equals(plan.status())) {
            plans.updatePlanStatus(planId, "published");
        }
        audit.write(
                "admin.plan.version.published", "plan_version", planId + "@" + version,
                Map.of("status", row.status()), Map.of("status", "published"));
        return versionView(plan, requireVersion(planId, version));
    }

    public Map<String, Object> retireVersion(String planId, int version) {
        PlanRow plan = requirePlan(planId);
        PlanVersionRow row = requireVersion(planId, version);
        plans.updateVersionStatus(planId, version, "retired");
        audit.write(
                "admin.plan.version.retired", "plan_version", planId + "@" + version,
                Map.of("status", row.status()), Map.of("status", "retired"));
        return versionView(plan, requireVersion(planId, version));
    }

    /** 套餐下架（全部版本不可再见）。 */
    public Map<String, Object> retirePlan(String planId) {
        PlanRow row = requirePlan(planId);
        plans.updatePlanStatus(planId, "retired");
        for (PlanVersionRow version : plans.listVersions(planId)) {
            if (!"retired".equals(version.status())) {
                plans.updateVersionStatus(planId, version.version(), "retired");
            }
        }
        audit.write(
                "admin.plan.retired", "plan", planId, Map.of("status", row.status()),
                Map.of("status", "retired"));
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
        view.put("limits", plans.listLimits(version.id()).stream()
                .map(limit -> Map.of(
                        "limit_key", (Object) limit.limitKey(),
                        "limit_value", (Object) limit.limitValue()))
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
