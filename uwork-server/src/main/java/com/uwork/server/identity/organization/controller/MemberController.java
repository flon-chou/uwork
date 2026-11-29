package com.uwork.server.identity.organization.controller;

import com.uwork.server.identity.organization.service.MemberService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.Map;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 成员管理端点（§7.8 Q-1/既有登记：成员列表/移除/自助退出/角色变更；登录态）。 */
@RestController
public class MemberController {

    private final SessionResolver sessionAuth;
    private final MemberService members;

    public MemberController(SessionResolver sessionAuth, MemberService members) {
        this.sessionAuth = sessionAuth;
        this.members = members;
    }

    @GetMapping("/api/v1/organizations/{id}/members")
    Map<String, Object> list(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return members.list(principal(authorization), id);
    }

    @DeleteMapping("/api/v1/organizations/{id}/members/{account_id}")
    Map<String, Object> remove(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @PathVariable("account_id") String accountId) {
        return members.remove(principal(authorization), id, accountId);
    }

    @PostMapping("/api/v1/organizations/{id}/leave")
    Map<String, Object> leave(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return members.leave(principal(authorization), id);
    }

    @PatchMapping("/api/v1/organizations/{id}/members/{account_id}/role")
    Map<String, Object> changeRole(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @PathVariable("account_id") String accountId,
            @RequestBody JsonNode body) {
        JsonNode role = body.path("role");
        return members.changeRole(
                principal(authorization), id, accountId,
                role.isMissingNode() || role.isNull() ? null : role.asString());
    }

    private SessionPrincipal principal(String authorization) {
        return sessionAuth.resolve(authorization);
    }
}
