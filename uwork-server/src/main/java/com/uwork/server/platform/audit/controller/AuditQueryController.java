package com.uwork.server.platform.audit.controller;

import com.uwork.server.platform.audit.service.AuditQueryService;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 审计查询管理面（GET /api/v1/admin/audit-events；§2.6.1 Q-1 裁定登记；operator 鉴权由拦截器统一收口）。 */
@RestController
@RequestMapping("/api/v1/admin")
public class AuditQueryController {

    private final AuditQueryService query;

    public AuditQueryController(AuditQueryService query) {
        this.query = query;
    }

    @GetMapping("/audit-events")
    Map<String, Object> query(
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to,
            @RequestParam(required = false) String actor_id,
            @RequestParam(required = false) String subject_type,
            @RequestParam(required = false) String subject_id,
            @RequestParam(required = false) String action,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        int cappedSize = Math.min(Math.max(1, size), 100);
        return query.query(from, to, actor_id, subject_type, subject_id, action, page, cappedSize);
    }
}
