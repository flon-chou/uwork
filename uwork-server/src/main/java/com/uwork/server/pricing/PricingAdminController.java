package com.uwork.server.pricing;

import com.uwork.server.admin.AdminAuditWriter;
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
    private final AdminAuditWriter audit;

    public PricingAdminController(PricingAnnounceConfig config, AdminAuditWriter audit) {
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
        config.update(days);
        audit.write(
                "admin.pricing-config.updated",
                "pricing_config",
                "announce_lead_days",
                Map.of("announce_lead_days", before),
                Map.of("announce_lead_days", days));
        return Map.of("announce_lead_days", config.announceLeadDays());
    }
}
