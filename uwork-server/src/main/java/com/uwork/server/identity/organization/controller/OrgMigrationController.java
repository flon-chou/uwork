package com.uwork.server.identity.organization.controller;

import com.uwork.server.identity.organization.service.OrgMigrationService;
import com.uwork.server.platform.audit.service.OperatorContext;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 组织迁入工具端点（§7.4.6/§7.8 Q-1 登记；operator 鉴权由拦截器收口；全程审计）。 */
@RestController
@RequestMapping("/api/v1/admin/org-migrations")
public class OrgMigrationController {

    private final OrgMigrationService service;

    public OrgMigrationController(OrgMigrationService service) {
        this.service = service;
    }

    @GetMapping("/{orgId}")
    Map<String, Object> dashboard(@PathVariable("orgId") String orgId) {
        return service.dashboard(orgId);
    }

    @PostMapping("/{orgId}/resend-pending")
    Map<String, Object> resendPending(
            @PathVariable("orgId") String orgId, @RequestBody JsonNode body) {
        java.util.List<String> ids = new java.util.ArrayList<>();
        if (body.path("invitation_ids").isArray()) {
            body.path("invitation_ids").forEach(node -> ids.add(node.asString()));
        }
        return service.resendPending(orgId, ids);
    }

    @PostMapping("/{orgId}/complete")
    Map<String, Object> complete(@PathVariable("orgId") String orgId) {
        return service.complete(orgId);
    }

    /** 迁入 CSV 建邀请（§7.4.6 步骤 3~4；2026-11-22 T04 登记；与组织侧同源）。 */
    @PostMapping("/{orgId}/invitations")
    Map<String, Object> importInvitations(
            @PathVariable("orgId") String orgId,
            @org.springframework.web.bind.annotation.RequestPart("file")
                    org.springframework.web.multipart.MultipartFile file)
            throws Exception {
        return service.importInvitations(orgId, OperatorContext.operatorId(), file.getBytes());
    }
}
