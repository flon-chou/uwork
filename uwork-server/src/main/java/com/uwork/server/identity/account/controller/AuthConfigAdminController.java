package com.uwork.server.identity.account.controller;

import com.uwork.server.identity.account.service.AuthConfigAdminService;
import com.uwork.server.platform.audit.service.OperatorContext;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 登录配置管理端（§7.2.2 Q-1 裁定登记；operator 鉴权由拦截器收口）。 */
@RestController
@RequestMapping("/api/v1/admin")
public class AuthConfigAdminController {

    private final AuthConfigAdminService service;

    public AuthConfigAdminController(AuthConfigAdminService service) {
        this.service = service;
    }

    @GetMapping("/auth-config")
    Map<String, Object> get() {
        return service.load();
    }

    @PutMapping("/auth-config")
    Map<String, Object> update(@RequestBody JsonNode body) {
        boolean forceLogout = body.path("force_logout_affected").asBoolean(false);
        return service.update(OperatorContext.operatorId(), body, forceLogout);
    }

    /** 影响预览（T12：改 POST——GET 携带请求体非合法 HTTP 形态；按 §7.2.2/§7.8 登记方法位，不落库）。 */
    @org.springframework.web.bind.annotation.PostMapping("/auth-config/impact-preview")
    Map<String, Object> impactPreview(@RequestBody JsonNode body) {
        return service.impactPreview(body);
    }
}
