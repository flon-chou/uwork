package com.uwork.server.identity.device.controller;

import com.uwork.server.identity.device.service.GatewayTokenService;
import com.uwork.server.identity.device.service.GatewayTokenService.IssuedToken;
import com.uwork.server.identity.device.dto.GatewayTokenIssueRequest;
import java.util.Map;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/** 网关令牌端点（POST /api/v1/gateway-tokens、DELETE /{id}；§6.9 登记，登录态）。 */
@RestController
public class GatewayTokenController {

    private final GatewayTokenService tokens;

    public GatewayTokenController(GatewayTokenService tokens) {
        this.tokens = tokens;
    }

    @PostMapping("/api/v1/gateway-tokens")
    IssuedToken issue(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody GatewayTokenIssueRequest request) {
        return tokens.issue(authorization, request);
    }

    @DeleteMapping("/api/v1/gateway-tokens/{id}")
    Map<String, Object> revoke(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable String id) {
        return tokens.revoke(authorization, id);
    }

}
