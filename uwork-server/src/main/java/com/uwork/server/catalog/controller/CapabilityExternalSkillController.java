package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.CapabilitySyncService;
import com.uwork.server.common.SessionResolver;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 外部技能目录端点（§3.17 目标契约；operator 鉴权由拦截器收口）：
 * 搜索/预览服务端代理；同步携带 Idempotency-Key（幂等操作者＝会话账号，不信任请求体账号字段）。
 */
@RestController
@RequestMapping("/api/v1/admin/capabilities/external/skills")
public class CapabilityExternalSkillController {

    private final CapabilitySyncService sync;
    private final SessionResolver sessionAuth;

    public CapabilityExternalSkillController(CapabilitySyncService sync, SessionResolver sessionAuth) {
        this.sync = sync;
        this.sessionAuth = sessionAuth;
    }

    @GetMapping("/search")
    com.uwork.server.catalog.dto.CapabilityExternalDtos.ExternalSearchResult search(
            @RequestParam("source") String source,
            @RequestParam(value = "keyword", required = false, defaultValue = "") String keyword,
            @RequestParam(value = "page", defaultValue = "1") int page) {
        return sync.search(source, keyword, page);
    }

    @GetMapping("/preview")
    com.uwork.server.catalog.dto.CapabilityExternalDtos.ExternalSkillPreview preview(
            @RequestParam("source") String source,
            @RequestParam("external_id") String externalId) {
        return sync.preview(source, externalId);
    }

    @PostMapping("/sync")
    Map<String, Object> sync(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader("Idempotency-Key") String idempotencyKey,
            @RequestBody Map<String, Object> body) {
        String actorAccountId = sessionAuth.resolve(authorization).accountId();
        String source = String.valueOf(body.get("source"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> items = (List<Map<String, Object>>) body.get("items");
        @SuppressWarnings("unchecked")
        List<String> categories = (List<String>) body.get("categories");
        return sync.sync(actorAccountId, idempotencyKey, source, items, categories);
    }
}
