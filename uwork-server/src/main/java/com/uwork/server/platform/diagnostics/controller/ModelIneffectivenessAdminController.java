package com.uwork.server.platform.diagnostics.controller;

import com.uwork.server.commerce.billing.controller.ReconcileAdminController;
import com.uwork.server.platform.diagnostics.service.DiagnosticsQueryService;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 模型参数不生效率聚合管理面（GET /api/v1/admin/model-ineffectiveness；US-PLT-17；
 * §9.5 2026-11-23 登记；P-6 落位＝admin 域，ReconcileAdminController 形制）：
 * operator 鉴权由拦截器收口；只读、元数据级无正文（REQ-QUALITY-04）；告警形态 MVP＝
 * console 聚合视图阈值标记（P-8），本端点只出聚合数据。
 */
@RestController
@RequestMapping("/api/v1/admin")
public class ModelIneffectivenessAdminController {

    private final DiagnosticsQueryService diagnostics;

    public ModelIneffectivenessAdminController(DiagnosticsQueryService diagnostics) {
        this.diagnostics = diagnostics;
    }

    @GetMapping("/model-ineffectiveness")
    Map<String, Object> aggregate(
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to,
            @RequestParam(name = "model_id", required = false) String modelId,
            @RequestParam(name = "channel_id", required = false) String channelId) {
        return diagnostics.aggregate(from, to, modelId, channelId);
    }
}
