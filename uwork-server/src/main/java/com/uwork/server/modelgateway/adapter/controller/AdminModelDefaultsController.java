package com.uwork.server.modelgateway.adapter.controller;

import com.uwork.server.modelgateway.adapter.service.ModelDefaultsService;
import com.uwork.server.platform.audit.service.OperatorContext;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * 平台级默认模型配置管理面（§9.11、ADR-034）：GET/PUT /api/v1/admin/model-defaults
 * （operator 鉴权由 /api/v1/admin/** 拦截器收口；PUT 版本化写入并写审计）。
 */
@RestController
public class AdminModelDefaultsController {

    private final ModelDefaultsService service;

    public AdminModelDefaultsController(ModelDefaultsService service) {
        this.service = service;
    }

    @GetMapping("/api/v1/admin/model-defaults")
    Map<String, Object> get() {
        return service.view();
    }

    @PutMapping("/api/v1/admin/model-defaults")
    Map<String, Object> update(@RequestBody JsonNode body) {
        String operator = OperatorContext.operatorIdOrNull();
        return service.update(body, operator == null ? "unknown" : operator);
    }
}
