package com.uwork.server.auth;

import com.uwork.server.auth.dto.AuthSessionResponse;
import com.uwork.server.auth.dto.LoginRequest;
import com.uwork.server.auth.dto.PasswordResetConfirmRequest;
import com.uwork.server.auth.dto.PasswordResetRequest;
import com.uwork.server.auth.dto.RefreshRequest;
import com.uwork.server.auth.dto.RegisterRequest;
import com.uwork.server.auth.dto.RequestCodeRequest;
import com.uwork.server.auth.dto.SessionPrincipal;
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
    private final LoginService loginService;
    private final SessionService sessionService;
    private final PasswordResetService passwordResetService;
    private final SessionAuth sessionAuth;

    public AuthController(
            RegistrationService registration,
            LoginService loginService,
            SessionService sessionService,
            PasswordResetService passwordResetService,
            SessionAuth sessionAuth) {
        this.registration = registration;
        this.loginService = loginService;
        this.sessionService = sessionService;
        this.passwordResetService = passwordResetService;
        this.sessionAuth = sessionAuth;
    }

    @PostMapping("/register/email/request-code")
    Map<String, Object> requestRegisterCode(
            @Valid @RequestBody RequestCodeRequest request, HttpServletRequest http) {
        registration.requestCode(request.email(), clientIp(http));
        return Map.of("sent", true);
    }

    @PostMapping("/register/email")
    AuthSessionResponse register(
            @Valid @RequestBody RegisterRequest request, HttpServletRequest http) {
        return registration.register(
                request.email(), request.code(), request.password(), clientIp(http));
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
        passwordResetService.requestReset(request.email(), clientIp(http));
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
