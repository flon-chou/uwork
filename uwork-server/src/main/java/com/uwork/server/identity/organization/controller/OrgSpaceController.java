package com.uwork.server.identity.organization.controller;

import com.uwork.server.identity.organization.service.OrgSpaceService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 组织空间端点（§8.8 Q-1 登记：目录/创建/改名归档；目录=有效成员、写=owner/admin）。 */
@RestController
public class OrgSpaceController {

    private final SessionResolver sessionAuth;
    private final OrgSpaceService spaces;

    public OrgSpaceController(SessionResolver sessionAuth, OrgSpaceService spaces) {
        this.sessionAuth = sessionAuth;
        this.spaces = spaces;
    }

    @GetMapping("/api/v1/organizations/{id}/spaces")
    Map<String, Object> list(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestParam(value = "since", required = false) String since) {
        return spaces.list(principal(authorization), id, since);
    }

    @PostMapping("/api/v1/organizations/{id}/spaces")
    Map<String, Object> create(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestBody JsonNode body) {
        return spaces.create(principal(authorization), id, textOrNull(body, "name"));
    }

    @PatchMapping("/api/v1/organizations/{id}/spaces/{space_id}")
    Map<String, Object> update(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @PathVariable("space_id") String spaceId,
            @RequestBody JsonNode body) {
        JsonNode archive = body.path("archive");
        return spaces.update(
                principal(authorization),
                id,
                spaceId,
                textOrNull(body, "name"),
                archive.isBoolean() ? archive.asBoolean() : null);
    }

    private SessionPrincipal principal(String authorization) {
        return sessionAuth.resolve(authorization);
    }

    private String textOrNull(JsonNode body, String field) {
        JsonNode node = body.path(field);
        return node.isMissingNode() || node.isNull() ? null : node.asString();
    }
}
