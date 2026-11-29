package com.uwork.server.identity.organization.controller;

import com.uwork.server.identity.organization.service.OrganizationService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 订阅读取面端点（§7.8/§5.3 Q-1 登记：订阅卡/auto-renew 开关/退订；owner/admin）。 */
@RestController
public class OrgSubscriptionController {

    private final SessionResolver sessionAuth;
    private final OrganizationService organizations;

    public OrgSubscriptionController(SessionResolver sessionAuth, OrganizationService organizations) {
        this.sessionAuth = sessionAuth;
        this.organizations = organizations;
    }

    @GetMapping("/api/v1/organizations/{id}/subscription")
    Map<String, Object> detail(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return organizations.subscriptionDetail(principal(authorization), id);
    }

    @PatchMapping("/api/v1/organizations/{id}/subscription/auto-renew")
    Map<String, Object> autoRenew(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestBody JsonNode body) {
        return organizations.setAutoRenew(
                principal(authorization), id, body.path("enabled").asBoolean(false));
    }

    @PostMapping("/api/v1/organizations/{id}/subscription/cancel")
    Map<String, Object> cancel(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return organizations.cancelSubscription(principal(authorization), id);
    }

    private SessionPrincipal principal(String authorization) {
        return sessionAuth.resolve(authorization);
    }
}
