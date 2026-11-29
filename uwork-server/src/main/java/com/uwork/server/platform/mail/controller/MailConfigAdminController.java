package com.uwork.server.platform.mail.controller;

import com.uwork.server.platform.mail.manager.EmailConnection;
import com.uwork.server.platform.mail.model.EmailPreset;
import com.uwork.server.platform.mail.model.MailTestResult;
import com.uwork.server.platform.mail.service.EmailPresetService;
import com.uwork.server.platform.mail.service.MailConfigService;
import com.uwork.server.platform.mail.service.MailConnectionTester;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 邮件配置管理端（§7.13；operator 鉴权由拦截器收口，明文风险二次确认在 console 侧）。 */
@RestController
@RequestMapping("/api/v1/admin")
public class MailConfigAdminController {

    private final MailConfigService service;
    private final EmailPresetService presets;
    private final MailConnectionTester connectionTester;

    public MailConfigAdminController(
            MailConfigService service,
            EmailPresetService presets,
            MailConnectionTester connectionTester) {
        this.service = service;
        this.presets = presets;
        this.connectionTester = connectionTester;
    }

    /** 服务商预设仅含非密钥默认值。 */
    @GetMapping("/email-presets")
    List<EmailPreset> presets() {
        return presets.presets();
    }

    @PutMapping("/email-config")
    Map<String, Object> save(@RequestBody JsonNode body) {
        requireBody(body);
        return service.save(
                body.path("provider_type").asString(null),
                body.path("connection"),
                body.path("credential").asString(null),
                body.path("from_email").asString(null),
                body.path("from_display").asString(null),
                body.path("expected_version").isNumber() ? body.path("expected_version").asInt() : null);
    }

    /** 邮件配置摘要 GET（T12 配置-2；§7.13 已登记路径 /api/v1/admin/mail-config/summary）：
     * 凭据仅「已配置」，永不回显。 */
    @org.springframework.web.bind.annotation.GetMapping("/mail-config/summary")
    Map<String, Object> summary() {
        return service.summary();
    }

    /** 仅建立 SMTP 认证会话，不发送业务邮件。 */
    @PostMapping("/email-config/connection-test")
    MailTestResult connectionTest(@RequestBody JsonNode body) {
        requireBody(body);
        JsonNode connection = body.path("connection");
        return connectionTester.testConnection(
                new EmailConnection(
                        connection.path("provider").asString(null),
                        connection.path("host").asString(null),
                        connection.path("port").asInt(0),
                        connection.path("security_mode").asString(null),
                        connection.path("username").asString(null)),
                body.path("credential").asString(null));
    }

    @PostMapping("/email-config/test")
    Map<String, Object> test(@RequestBody JsonNode body) {
        requireBody(body);
        return service.testSend(body.path("to").asString(null));
    }

    private static void requireBody(JsonNode body) {
        if (body == null || body.isNull()) {
            throw new IllegalArgumentException("请求体必填");
        }
    }
}
