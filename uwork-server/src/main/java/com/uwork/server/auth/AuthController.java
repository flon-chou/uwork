package com.uwork.server.auth;

import com.uwork.server.auth.dto.AuthSessionResponse;
import com.uwork.server.auth.dto.LoginRequest;
import com.uwork.server.auth.dto.PasswordResetConfirmRequest;
import com.uwork.server.auth.dto.PasswordResetRequest;
import com.uwork.server.auth.dto.RefreshRequest;
import com.uwork.server.auth.dto.RegisterRequest;
import com.uwork.server.auth.dto.RequestCodeRequest;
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

    public AuthController(
            RegistrationService registration,
            LoginService loginService,
            SessionService sessionService,
            PasswordResetService passwordResetService) {
        this.registration = registration;
        this.loginService = loginService;
        this.sessionService = sessionService;
        this.passwordResetService = passwordResetService;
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

    static String clientIp(HttpServletRequest http) {
        String forwarded = http.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            return forwarded.split(",")[0].strip();
        }
        return http.getRemoteAddr();
    }
}
