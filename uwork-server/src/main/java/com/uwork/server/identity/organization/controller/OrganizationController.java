package com.uwork.server.identity.organization.controller;

import com.uwork.server.identity.organization.service.OrganizationService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 组织信息面端点（§7.8 Q-1 登记：GET 组织详情/PATCH 信息维护/GET /me/organization；登录态）。 */
@RestController
public class OrganizationController {

    private final SessionResolver sessionAuth;
    private final OrganizationService organizations;

    public OrganizationController(SessionResolver sessionAuth, OrganizationService organizations) {
        this.sessionAuth = sessionAuth;
        this.organizations = organizations;
    }

    @GetMapping("/api/v1/me/organization")
    Map<String, Object> me(@RequestHeader(value = "Authorization", required = false) String authorization) {
        return organizations.overview(principal(authorization));
    }

    @GetMapping("/api/v1/organizations/{id}")
    Map<String, Object> detail(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return organizations.detail(principal(authorization), id);
    }

    @PatchMapping("/api/v1/organizations/{id}")
    Map<String, Object> updateInfo(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestBody JsonNode body) {
        String name = textOrNull(body, "name");
        String creditCode = textOrNull(body, "credit_code");
        return organizations.updateInfo(principal(authorization), id, name, creditCode);
    }

    private SessionPrincipal principal(String authorization) {
        return sessionAuth.resolve(authorization);
    }

    private String textOrNull(JsonNode body, String field) {
        JsonNode node = body.path(field);
        return node.isMissingNode() || node.isNull() ? null : node.asString();
    }
}
