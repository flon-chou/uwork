package com.uwork.server.commerce.pricing.controller;

import com.uwork.server.commerce.pricing.PricingAnnounceConfig;
import com.uwork.server.platform.audit.OperatorContext;
import com.uwork.server.platform.audit.OperatorAuditWriter;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * 价格公告配置（§5.7 Q-13 裁定登记）：GET/PUT /api/v1/admin/pricing-config
 * （operator 鉴权由拦截器收口；PUT 写审计，错误码未登记专属码、越界按 400 拒绝）。
 */
@RestController
public class PricingAdminController {

    private final PricingAnnounceConfig config;
    private final OperatorAuditWriter audit;

    public PricingAdminController(PricingAnnounceConfig config, OperatorAuditWriter audit) {
        this.config = config;
        this.audit = audit;
    }

    @GetMapping("/api/v1/admin/pricing-config")
    Map<String, Object> get() {
        return Map.of("announce_lead_days", config.announceLeadDays());
    }

    @PutMapping("/api/v1/admin/pricing-config")
    Map<String, Object> update(@RequestBody JsonNode body) {
        int before = config.announceLeadDays();
        int days = body.path("announce_lead_days").asInt(-1);
        Integer expectedVersion = body.path("expected_version").isNumber() ? body.path("expected_version").asInt() : null;
        int newVersion = config.update(days, expectedVersion,
                OperatorContext.operatorIdOrNull() == null
                        ? "unknown" : OperatorContext.operatorIdOrNull());
        // 保存前后值与成功审计同事务（T12 配置-2；审计含版本引用）
        audit.write(
                "admin.pricing-config.updated",
                "pricing_config",
                "announce_lead_days@" + newVersion,
                Map.of("announce_lead_days", before, "version", newVersion - 1),
                Map.of("announce_lead_days", days, "version", newVersion));
        return Map.of("announce_lead_days", config.announceLeadDays(), "version", newVersion);
    }
}
