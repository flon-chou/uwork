package com.uwork.server.identity.organization.controller;

import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.platform.audit.OperatorContext;
import com.uwork.server.identity.organization.service.OrganizationService;
import java.util.Map;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * 运营组织端点（§7.4.6/§7.8 Q-1 登记：建组织/过渡套餐代开/暂停/恢复；operator 鉴权由
 * 拦截器收口；全程审计 OperatorAuditWriter）。
 */
@RestController
@RequestMapping("/api/v1/admin/organizations")
public class OrganizationAdminController {

    private final OrganizationService organizations;

    public OrganizationAdminController(OrganizationService organizations) {
        this.organizations = organizations;
    }

    @PostMapping
    Map<String, Object> create(@RequestBody JsonNode body) {
        rejectUnknownFields(body, java.util.Set.of("name", "credit_code", "owner_account_id"));
        return organizations.adminCreate(
                OperatorContext.operatorIdOrNull(),
                textOrNull(body, "name"),
                textOrNull(body, "credit_code"),
                textOrNull(body, "owner_account_id"));
    }

    @PostMapping("/{orgId}/subscriptions/grant")
    Map<String, Object> grant(@PathVariable("orgId") String orgId, @RequestBody JsonNode body) {
        rejectUnknownFields(body, java.util.Set.of("plan_id"));
        return organizations.grantTransitionPlan(
                OperatorContext.operatorIdOrNull(),
                orgId,
                textOrNull(body, "plan_id"));
    }

    @PostMapping("/{orgId}/suspend")
    Map<String, Object> suspend(@PathVariable("orgId") String orgId) {
        return organizations.suspend(OperatorContext.operatorIdOrNull(), orgId);
    }

    @PostMapping("/{orgId}/restore")
    Map<String, Object> restore(@PathVariable("orgId") String orgId) {
        return organizations.restore(OperatorContext.operatorIdOrNull(), orgId);
    }

    private static void rejectUnknownFields(JsonNode body, java.util.Set<String> allowed) {
        for (String field : body.propertyNames()) {
            if (!allowed.contains(field)) {
                throw new IllegalArgumentException("组织管理请求含未受理字段：" + field);
            }
        }
    }

    private String textOrNull(JsonNode body, String field) {
        JsonNode node = body.path(field);
        return node.isMissingNode() || node.isNull() ? null : node.asString();
    }
}
