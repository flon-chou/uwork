package com.uwork.server.commerce.plan.controller;

import com.uwork.server.commerce.plan.service.PlanAdminService;
import com.uwork.server.commerce.plan.service.TrialGrantService;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 套餐当前配置与体验发放摘要管理面。 */
@RestController
@RequestMapping("/api/v1/admin")
public class PlanAdminController {

    private final PlanAdminService service;
    private final TrialGrantService trial;

    public PlanAdminController(PlanAdminService service, TrialGrantService trial) {
        this.service = service;
        this.trial = trial;
    }

    @PostMapping("/plans")
    Map<String, Object> create(@RequestBody JsonNode body) {
        return service.create(body);
    }

    @GetMapping("/plans")
    List<Map<String, Object>> list(@RequestParam(required = false) String audience) {
        return service.list(audience);
    }

    @PatchMapping("/plans/{id}")
    Map<String, Object> update(@PathVariable("id") String id, @RequestBody JsonNode body) {
        return service.update(id, body);
    }

    @GetMapping("/trial-metrics")
    Map<String, Object> trialMetrics() {
        return trial.trialMetrics();
    }
}
