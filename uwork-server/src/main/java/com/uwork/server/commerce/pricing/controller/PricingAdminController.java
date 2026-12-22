package com.uwork.server.commerce.pricing.controller;

import com.uwork.server.commerce.pricing.service.ExchangeRatioAdminService;
import com.uwork.server.commerce.pricing.service.PricingAnnounceConfig;
import com.uwork.server.platform.audit.service.OperatorContext;
import com.uwork.server.common.AuditPort;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * 价格配置管理面：价格公告配置（§5.7 Q-13 裁定登记）与平台积分兑换比例（US-PLT-20）。
 * GET/PUT /api/v1/admin/pricing-config、GET/PUT /api/v1/admin/exchange-ratio
 * （operator 鉴权由拦截器收口；PUT 写审计）。
 */
@RestController
public class PricingAdminController {

    private final PricingAnnounceConfig config;
    private final ExchangeRatioAdminService exchangeRatioService;
    private final AuditPort audit;

    public PricingAdminController(
            PricingAnnounceConfig config,
            ExchangeRatioAdminService exchangeRatioService,
            AuditPort audit) {
        this.config = config;
        this.exchangeRatioService = exchangeRatioService;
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

    @GetMapping("/api/v1/admin/exchange-ratio")
    Map<String, Object> getExchangeRatio() {
        return exchangeRatioService.view();
    }

    @PutMapping("/api/v1/admin/exchange-ratio")
    Map<String, Object> putExchangeRatio(@RequestBody JsonNode body) {
        String operator = OperatorContext.operatorIdOrNull();
        return exchangeRatioService.update(body, operator == null ? "unknown" : operator);
    }
}
