package com.uwork.server.identity.organization.controller;

import com.uwork.server.identity.organization.service.QuotaService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.math.BigDecimal;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 额度配置端点（§5.9 Q-1 登记：GET/PUT quota、POST quota/requests；登录态）。 */
@RestController
public class QuotaController {

    private final SessionResolver sessionAuth;
    private final QuotaService quotas;

    public QuotaController(SessionResolver sessionAuth, QuotaService quotas) {
        this.sessionAuth = sessionAuth;
        this.quotas = quotas;
    }

    @GetMapping("/api/v1/organizations/{id}/quota")
    Map<String, Object> list(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestParam(value = "period", required = false) String period) {
        return quotas.list(principal(authorization), id, period);
    }

    @PutMapping("/api/v1/organizations/{id}/quota")
    Map<String, Object> setQuota(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestBody JsonNode body) {
        JsonNode credits = body.path("quota_credits");
        BigDecimal quotaCredits = null;
        if (credits.isNumber()) {
            quotaCredits = credits.decimalValue();
        } else if (credits.isTextual()) {
            try {
                quotaCredits = new BigDecimal(credits.asString().trim());
            } catch (NumberFormatException e) {
                quotaCredits = new BigDecimal("-1"); // 走 ORG_QUOTA_INVALID 统一拒绝
            }
        }
        return quotas.setQuota(
                principal(authorization),
                id,
                body.path("account_id").asString(null),
                textOrNull(body, "period"),
                quotaCredits);
    }

    @PostMapping("/api/v1/organizations/{id}/quota/requests")
    Map<String, Object> requestQuota(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestBody(required = false) JsonNode body) {
        return quotas.requestQuota(
                principal(authorization), id, body == null ? null : textOrNull(body, "reason"));
    }

    private SessionPrincipal principal(String authorization) {
        return sessionAuth.resolve(authorization);
    }

    private String textOrNull(JsonNode body, String field) {
        JsonNode node = body.path(field);
        return node.isMissingNode() || node.isNull() ? null : node.asString();
    }
}
