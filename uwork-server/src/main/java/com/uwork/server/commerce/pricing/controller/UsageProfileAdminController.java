package com.uwork.server.commerce.pricing.controller;

import com.uwork.server.commerce.pricing.service.UsageProfileAdminService;
import com.uwork.server.platform.audit.service.OperatorContext;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * 平台用量画像管理面（US-PLT-21）：GET/PUT /api/v1/admin/usage-profile
 * （operator 鉴权由 /api/v1/admin/** 拦截器收口；PUT 写审计，不触发重发平台价或重算套餐）。
 */
@RestController
public class UsageProfileAdminController {

    private final UsageProfileAdminService service;

    public UsageProfileAdminController(UsageProfileAdminService service) {
        this.service = service;
    }

    @GetMapping("/api/v1/admin/usage-profile")
    Map<String, Object> get() {
        return service.view();
    }

    @PutMapping("/api/v1/admin/usage-profile")
    Map<String, Object> update(@RequestBody JsonNode body) {
        String operator = OperatorContext.operatorIdOrNull();
        return service.update(body, operator == null ? "unknown" : operator);
    }
}
