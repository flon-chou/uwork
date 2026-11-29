package com.uwork.server.identity.account.controller;

import com.uwork.server.identity.account.service.HumanVerificationService;
import com.uwork.server.identity.account.service.LoginService;
import com.uwork.server.identity.account.service.PasswordResetService;
import com.uwork.server.identity.account.service.RegistrationService;
import com.uwork.server.identity.account.service.SessionAuth;
import com.uwork.server.identity.account.service.SessionService;
import com.uwork.server.identity.account.dto.AuthSessionResponse;
import com.uwork.server.identity.account.dto.LoginRequest;
import com.uwork.server.identity.account.dto.PasswordResetConfirmRequest;
import com.uwork.server.identity.account.dto.PasswordResetRequest;
import com.uwork.server.identity.account.dto.RefreshRequest;
import com.uwork.server.identity.account.dto.RegisterRequest;
import com.uwork.server.identity.account.dto.RequestCodeRequest;
import com.uwork.server.common.SessionPrincipal;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 认证端点（端点清单=软件设计 §7.8）。 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final RegistrationService registration;
    private final HumanVerificationService humanVerification;
    private final LoginService loginService;
    private final SessionService sessionService;
    private final PasswordResetService passwordResetService;
    private final SessionAuth sessionAuth;

    public AuthController(
            RegistrationService registration,
            LoginService loginService,
            SessionService sessionService,
            PasswordResetService passwordResetService,
            SessionAuth sessionAuth,
            HumanVerificationService humanVerification) {
        this.registration = registration;
        this.humanVerification = humanVerification;
        this.loginService = loginService;
        this.sessionService = sessionService;
        this.passwordResetService = passwordResetService;
        this.sessionAuth = sessionAuth;
    }

    /** T12 受控验证页入口（§7.8 登记）：所属栈托管 HTTPS 页，公开配置仅站点标识/模式，无私钥。 */
    @org.springframework.web.bind.annotation.GetMapping("/human-verification")
    org.springframework.http.ResponseEntity<String> humanVerificationPage() {
        Map<String, Object> config = humanVerification.publicConfig();
        String page = """
                <!DOCTYPE html>
                <html lang="zh-CN"><head><meta charset="utf-8"><title>UWork 人机验证</title>
                <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script></head>
                <body><h2>UWork 人机验证</h2>
                <div id="hv-site-key" data-site-key="__SITE_KEY__" data-mode="__MODE__"></div>
                <div class="cf-turnstile" data-sitekey="__SITE_KEY__" data-action="register_request_code"></div>
                <p>完成上方校验后，返回客户端继续。本页面不承载账号凭据。</p>
                </body></html>
                """
                .replace("__SITE_KEY__", String.valueOf(config.get("site_key")))
                .replace("__MODE__", String.valueOf(config.get("mode")));
        return org.springframework.http.ResponseEntity.ok()
                .contentType(org.springframework.http.MediaType.TEXT_HTML)
                .body(page);
    }

    @PostMapping("/register/email/request-code")
    Map<String, Object> requestRegisterCode(
            @Valid @RequestBody RequestCodeRequest request, HttpServletRequest http) {
        registration.requestCode(request.email(), clientIp(http), request.human_verification_token());
        return Map.of("sent", true);
    }

    @PostMapping("/register/email")
    AuthSessionResponse register(
            @Valid @RequestBody RegisterRequest request, HttpServletRequest http) {
        return registration.register(
                request.email(), request.code(), request.password(), clientIp(http));
    }

    /** 一步建号（§7.4.2/§7.8 登记；US-CLI-04）：token＋密码，不受开放注册开关限制。 */
    @PostMapping("/register/invited")
    AuthSessionResponse registerInvited(
            @RequestBody Map<String, String> body, HttpServletRequest http) {
        return registration.registerInvited(
                body.get("token"), body.get("password"), clientIp(http));
    }

    @PostMapping("/login/email")
    AuthSessionResponse login(@Valid @RequestBody LoginRequest request, HttpServletRequest http) {
        return loginService.login(request.email(), request.password(), clientIp(http));
    }

    @PostMapping("/refresh")
    AuthSessionResponse refresh(@Valid @RequestBody RefreshRequest request) {
        return sessionService.rotate(request.refresh_token());
    }

    /** 登出（§7.8 T01 登记）：仅撤销当前 Bearer 对应稳定会话。 */
    @PostMapping("/logout")
    Map<String, Object> logout(HttpServletRequest http) {
        SessionPrincipal principal = sessionAuth.resolve(http.getHeader("Authorization"));
        sessionService.logout(principal.authSessionId());
        return Map.of("logged_out", true);
    }

    @PostMapping("/password/reset")
    ResponseEntity<Map<String, Object>> requestReset(
            @Valid @RequestBody PasswordResetRequest request, HttpServletRequest http) {
        passwordResetService.requestReset(request.email(), clientIp(http),
                request.human_verification_token());
        return ResponseEntity.accepted().body(Map.of("sent", true));
    }

    @PostMapping("/password/reset/confirm")
    Map<String, Object> confirmReset(
            @Valid @RequestBody PasswordResetConfirmRequest request, HttpServletRequest http) {
        passwordResetService.confirmReset(request.token(), request.new_password(), clientIp(http));
        return Map.of("reset", true);
    }

    /**
     * 客户端 IP：不再无条件信任 X-Forwarded-For（F39/T02）——伪造头不得改变限流键。
     * 部署在可信代理后时由 spring.server.forward-headers-strategy 在容器层改写 remoteAddr，
     * 应用代码统一取 remoteAddr。
     */
    static String clientIp(HttpServletRequest http) {
        return http.getRemoteAddr();
    }
}
