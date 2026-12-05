package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.ExternalIconService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 外部目录浏览图标代理（§3.17 2026-12-05 裁定登记）：只读搜索预热短 TTL 缓存，
 * 不注册、不落盘；operator 鉴权由拦截器收口；未命中 404 由前端回退类型默认。
 * 响应沙箱口径同图标资产读取面（nosniff＋CSP，直接打开不执行脚本/不加载外部资源）。
 */
@RestController
@RequestMapping("/api/v1/admin/capabilities")
public class CapabilityExternalIconController {

    private final ExternalIconService externalIcons;

    public CapabilityExternalIconController(ExternalIconService externalIcons) {
        this.externalIcons = externalIcons;
    }

    @GetMapping("/external/icon")
    ResponseEntity<byte[]> icon(
            @RequestParam("source") String source,
            @RequestParam("external_id") String externalId) {
        ExternalIconService.CachedIcon icon = externalIcons.browseIcon(source, externalId)
                .orElseThrow(() -> new ApiException(
                        ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND,
                        "浏览图标未命中：" + source + "/" + externalId));
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(icon.contentType()))
                .header(HttpHeaders.CACHE_CONTROL, "private, max-age=300")
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .body(icon.bytes());
    }
}