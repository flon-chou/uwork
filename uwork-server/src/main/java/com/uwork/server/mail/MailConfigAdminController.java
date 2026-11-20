package com.uwork.server.mail;

import java.util.Map;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 邮件配置管理端（§7.13 登记两端点；operator 鉴权由拦截器收口；二次确认在 console 侧）。 */
@RestController
@RequestMapping("/api/v1/admin")
public class MailConfigAdminController {

    private final MailConfigService service;

    public MailConfigAdminController(MailConfigService service) {
        this.service = service;
    }

    @PutMapping("/email-config")
    Map<String, Object> save(@RequestBody JsonNode body) {
        return service.save(
                body.path("provider_type").asString(null),
                body.path("connection"),
                body.path("credential").asString(null),
                body.path("from_domain").asString(null),
                body.path("from_display").asString(null),
                body.path("expected_version").isNumber() ? body.path("expected_version").asInt() : null);
    }

    /** 邮件配置摘要 GET（T12 配置-2；§7.13 已登记路径 /api/v1/admin/mail-config/summary）：
     * 凭据仅「已配置」，永不回显。 */
    @org.springframework.web.bind.annotation.GetMapping("/mail-config/summary")
    Map<String, Object> summary() {
        return service.summary();
    }

    @PostMapping("/email-config/test")
    Map<String, Object> test(@RequestBody JsonNode body) {
        return service.testSend(body.path("to").asString(null));
    }
}
