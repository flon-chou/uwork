package com.uwork.server.plan;

import com.uwork.server.plan.PlanRepository.LimitRow;
import com.uwork.server.plan.PlanRepository.PlanRow;
import com.uwork.server.plan.PlanRepository.PlanVersionRow;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 公开套餐卡（GET /api/v1/public/plans；§5.9 登记）：免登录返回在售套餐与价格表；
 * 版本缓存口径同 pricing（Cache-Control 短缓存）；购买引导登录（下单归阶段 4/5，本端点只读）。
 */
@RestController
public class PublicPlansController {

    private final PlanRepository plans;

    public PublicPlansController(PlanRepository plans) {
        this.plans = plans;
    }

    @GetMapping("/api/v1/public/plans")
    public ResponseEntity<List<Map<String, Object>>> list(
            @RequestParam(required = false) String audience) {
        List<Map<String, Object>> items = new ArrayList<>();
        for (PlanRow plan : plans.listPlans(audience)) {
            if (!"published".equals(plan.status())) {
                continue;
            }
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("plan_id", plan.id());
            view.put("code", plan.code());
            view.put("audience", plan.audience());
            List<Map<String, Object>> versions = new ArrayList<>();
            for (PlanVersionRow version : plans.listVersions(plan.id())) {
                if (!"published".equals(version.status())) {
                    continue;
                }
                Map<String, Object> versionView = new LinkedHashMap<>();
                // 整改 F-28：公开卡版本行携 plan_version_id（§5.12 下单定位符；开通向导据此选版）
                versionView.put("plan_version_id", version.id());
                versionView.put("version", version.version());
                versionView.put("price", version.price());
                versionView.put("currency", version.currency());
                versionView.put("billing_cycle", version.billingCycle());
                versionView.put("credits_included", version.creditsIncluded());
                versionView.put("bonus_credits", version.bonusCredits());
                versionView.put("validity_days", version.validityDays());
                versionView.put("seat_count", version.seatCount());
                List<Map<String, Object>> limits = new ArrayList<>();
                for (LimitRow limit : plans.listLimits(version.id())) {
                    Map<String, Object> limitView = new LinkedHashMap<>();
                    limitView.put("limit_key", limit.limitKey());
                    limitView.put("limit_value", limit.limitValue());
                    limits.add(limitView);
                }
                versionView.put("limits", limits);
                versions.add(versionView);
            }
            view.put("versions", versions);
            if (!versions.isEmpty()) {
                // 在售＝有 published 版本；版本全部退役后不再出现在公开卡（版本缓存口径同 pricing）
                items.add(view);
            }
        }
        return ResponseEntity.ok()
                .header(HttpHeaders.CACHE_CONTROL, "public, max-age=60")
                .body(items);
    }
}
