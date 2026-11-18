package com.uwork.server.auth;

import com.uwork.server.auth.dto.AuthSessionResponse;
import com.uwork.server.auth.dto.RegisterRequest;
import com.uwork.server.auth.dto.RequestCodeRequest;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.Map;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 认证端点（端点清单=软件设计 §7.8）。 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final RegistrationService registration;

    public AuthController(RegistrationService registration) {
        this.registration = registration;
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

    static String clientIp(HttpServletRequest http) {
        String forwarded = http.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            return forwarded.split(",")[0].strip();
        }
        return http.getRemoteAddr();
    }
}
