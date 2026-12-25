package com.uwork.server.identity.environment.controller;

import com.uwork.server.common.SessionResolver;
import com.uwork.server.identity.environment.service.IpLocationService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/** 所在地粗定位面（§7.8；US-PLT-23）。登录态；不落库、不写日志与审计。 */
@RestController
public class EnvironmentController {

    private final SessionResolver sessionAuth;
    private final IpLocationService locations;

    public EnvironmentController(SessionResolver sessionAuth, IpLocationService locations) {
        this.sessionAuth = sessionAuth;
        this.locations = locations;
    }

    @GetMapping("/api/v1/me/environment")
    Map<String, Object> environment(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            HttpServletRequest request) {
        // 仅为强制登录态：解析失败即由既有异常映射返回 401，主体本身不参与解析。
        sessionAuth.resolve(authorization);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("location", locations.resolve(request.getRemoteAddr()));
        return body;
    }
}
