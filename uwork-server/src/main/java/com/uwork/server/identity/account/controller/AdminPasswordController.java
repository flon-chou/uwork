package com.uwork.server.identity.account.controller;

import com.uwork.server.identity.account.service.AdminPasswordService;
import com.uwork.server.platform.audit.service.OperatorContext;
import com.uwork.server.identity.account.dto.AdminPasswordChangeRequest;
import jakarta.validation.Valid;
import java.util.Map;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 运营改密端点（软件设计 §7.8；运营端双入口计划 T4）：`PUT /api/v1/admin/me/password`（操作者取拦截器上下文）。 */
@RestController
@RequestMapping("/api/v1/admin/me")
public class AdminPasswordController {

    private final AdminPasswordService passwords;

    public AdminPasswordController(AdminPasswordService passwords) {
        this.passwords = passwords;
    }

    @PutMapping("/password")
    Map<String, Object> changePassword(@Valid @RequestBody AdminPasswordChangeRequest request) {
        return passwords.changePassword(
                OperatorContext.operatorIdOrNull(), request.old_password(), request.new_password());
    }
}
