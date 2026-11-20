package com.uwork.server.plan;

import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 套餐管理面（/api/v1/admin/plans**＋trial-metrics；§5.3 Q-1 裁定登记；operator 鉴权由拦截器收口）。 */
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
        return service.create(body.path("code").asString(null), body.path("audience").asString(null));
    }

    @GetMapping("/plans")
    List<Map<String, Object>> list(@RequestParam(required = false) String audience) {
        return service.list(audience);
    }

    @PostMapping("/plans/{id}/versions")
    Map<String, Object> createVersion(@PathVariable("id") String id, @RequestBody JsonNode body) {
        return service.createVersion(id, body);
    }

    @PostMapping("/plans/{id}/versions/{v}/publish")
    Map<String, Object> publish(@PathVariable("id") String id, @PathVariable("v") int version) {
        return service.publish(id, version);
    }

    @PostMapping("/plans/{id}/versions/{v}/retire")
    Map<String, Object> retireVersion(@PathVariable("id") String id, @PathVariable("v") int version) {
        return service.retireVersion(id, version);
    }

    @PostMapping("/plans/{id}/retire")
    Map<String, Object> retirePlan(@PathVariable("id") String id) {
        return service.retirePlan(id);
    }

    /** 体验套餐发放水位（US-PLT-10 数据半边）。 */
    @GetMapping("/trial-metrics")
    Map<String, Object> trialMetrics() {
        return trial.trialMetrics();
    }
}
