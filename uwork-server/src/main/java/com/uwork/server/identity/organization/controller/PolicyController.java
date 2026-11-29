package com.uwork.server.identity.organization.controller;

import com.uwork.server.identity.organization.service.PolicyService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 策略配置端点（§5.3/§7.8 Q-1 登记：GET/PUT policy；owner/admin）。 */
@RestController
public class PolicyController {

    private final SessionResolver sessionAuth;
    private final PolicyService policies;

    public PolicyController(SessionResolver sessionAuth, PolicyService policies) {
        this.sessionAuth = sessionAuth;
        this.policies = policies;
    }

    @GetMapping("/api/v1/organizations/{id}/policy")
    Map<String, Object> get(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return policies.get(principal(authorization), id);
    }

    @PutMapping("/api/v1/organizations/{id}/policy")
    Map<String, Object> update(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestBody JsonNode body) {
        return policies.update(principal(authorization), id, body);
    }

    private SessionPrincipal principal(String authorization) {
        return sessionAuth.resolve(authorization);
    }
}
