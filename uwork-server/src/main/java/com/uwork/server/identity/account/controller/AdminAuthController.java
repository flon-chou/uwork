package com.uwork.server.identity.account.controller;

import com.uwork.server.identity.account.service.AdminLoginService;
import com.uwork.server.identity.account.dto.AuthSessionResponse;
import com.uwork.server.identity.account.dto.LoginRequest;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 运营登录端点（软件设计 §7.8；运营端双入口计划 T2）：`POST /api/v1/admin/auth/login`。
 * 公开可达（管理端鉴权拦截器对本路径豁免——登录前无 admin 会话域令牌），防护＝凭据校验、
 * 账号锁定与入口 IP 限流；建议仅政务网/内网可达（部署项）。
 */
@RestController
@RequestMapping("/api/v1/admin/auth")
public class AdminAuthController {

    private final AdminLoginService adminLogin;

    public AdminAuthController(AdminLoginService adminLogin) {
        this.adminLogin = adminLogin;
    }

    @PostMapping("/login")
    AuthSessionResponse login(@Valid @RequestBody LoginRequest request, HttpServletRequest http) {
        return adminLogin.login(request.email(), request.password(), AuthController.clientIp(http));
    }
}
