package com.uwork.server.expert;

import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 专家管理面（/api/v1/admin/experts**；§4.9 登记端点；operator 鉴权由拦截器收口）。 */
@RestController
@RequestMapping("/api/v1/admin")
public class ExpertAdminController {

    private final ExpertAdminService service;

    public ExpertAdminController(ExpertAdminService service) {
        this.service = service;
    }

    @PostMapping("/experts")
    Map<String, Object> create(@RequestBody JsonNode body) {
        return service.create(
                text(body, "kind"),
                text(body, "display_name"),
                text(body, "summary"),
                text(body, "publisher"),
                text(body, "icon_url"),
                text(body, "persona"),
                body.path("bindings"),
                body.path("permissions"),
                body.path("authorization_requirements"),
                body.path("team_config"));
    }

    @GetMapping("/experts")
    Map<String, Object> list(@RequestParam(required = false) String kind) {
        return service.list(kind);
    }

    @PutMapping("/experts/{id}/definitions")
    Map<String, Object> newDefinition(@PathVariable("id") String id, @RequestBody JsonNode body) {
        return service.newDefinitionDraft(
                id,
                text(body, "persona"),
                body.path("bindings"),
                body.path("permissions"),
                body.path("authorization_requirements"),
                body.path("team_config"));
    }

    @PostMapping("/experts/{id}/versions/{v}/publish")
    Map<String, Object> publish(@PathVariable("id") String id, @PathVariable("v") int version) {
        return service.publish(id, version);
    }

    @PostMapping("/experts/{id}/retire")
    Map<String, Object> retire(@PathVariable("id") String id) {
        return service.retire(id);
    }

    private static String text(JsonNode body, String field) {
        JsonNode node = body.path(field);
        return node.isTextual() ? node.asString() : null;
    }
}
