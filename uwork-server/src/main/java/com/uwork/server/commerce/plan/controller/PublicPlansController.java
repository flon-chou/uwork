package com.uwork.server.commerce.plan.controller;

import com.uwork.server.commerce.plan.model.PlanDO;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 公开套餐免登录返回当前在售商品配置。 */
@RestController
public class PublicPlansController {

    private final com.uwork.server.commerce.plan.service.PlanSnapshotService plans;

    public PublicPlansController(com.uwork.server.commerce.plan.service.PlanSnapshotService plans) {
        this.plans = plans;
    }

    @GetMapping("/api/v1/public/plans")
    public ResponseEntity<List<Map<String, Object>>> list(
            @RequestParam(required = false) String audience) {
        List<Map<String, Object>> items = plans.listPlans(audience).stream()
                .filter(plan -> "active".equals(plan.status()))
                .map(PublicPlansController::planView)
                .toList();
        return ResponseEntity.ok()
                .header(HttpHeaders.CACHE_CONTROL, "public, max-age=60")
                .body(items);
    }

    private static Map<String, Object> planView(PlanDO plan) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("plan_id", plan.id());
        view.put("name", plan.name());
        view.put("audience", plan.audience());
        view.put("status", plan.status());
        view.put("price", plan.price());
        view.put("currency", plan.currency());
        view.put("billing_cycle", plan.billingCycle());
        view.put("credits_included", plan.creditsIncluded());
        view.put("bonus_credits", plan.bonusCredits());
        view.put("validity_days", plan.validityDays());
        view.put("seat_count", plan.seatCount());
        view.put("config_version", plan.configVersion());
        return view;
    }
}
