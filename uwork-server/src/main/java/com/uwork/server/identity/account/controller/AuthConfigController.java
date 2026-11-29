package com.uwork.server.identity.account.controller;

import com.uwork.server.identity.account.service.AuthConfigService;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 公开登录配置（US-CLI-05 服务半边；软件设计 §7.2.2：max-age=60 + ETag）。 */
@RestController
@RequestMapping("/api/v1/public")
public class AuthConfigController {

    private final AuthConfigService service;

    public AuthConfigController(AuthConfigService service) {
        this.service = service;
    }

    @GetMapping("/auth-config")
    ResponseEntity<Map<String, Object>> authConfig(
            @RequestHeader(value = HttpHeaders.IF_NONE_MATCH, required = false)
                    String ifNoneMatch) {
        AuthConfigService.AuthConfigView config = service.load();
        String etag = "\"" + config.etag() + "\"";
        HttpHeaders headers = new HttpHeaders();
        headers.set(HttpHeaders.CACHE_CONTROL, "max-age=60");
        headers.set(HttpHeaders.ETAG, etag);
        if (etag.equals(ifNoneMatch)) {
            return new ResponseEntity<>(headers, HttpStatus.NOT_MODIFIED);
        }
        return new ResponseEntity<>(config.body(), headers, HttpStatus.OK);
    }
}
