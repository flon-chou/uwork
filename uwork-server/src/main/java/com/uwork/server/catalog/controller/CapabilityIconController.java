package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.CapabilityIconService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.identity.account.service.AdminAccountService;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * 能力图标端点（§3.17 登记）：POST /api/v1/admin/capability-icons（multipart 上传，operator 鉴权
 * 由拦截器收口）与 GET /api/v1/capability-icons/{key}（图标资产读取面，登录态）。
 * 读取面访问控制（§3.17/§5.4）：已发布能力引用的图标＝已登录消费面可读（管理端/客户端同源）；
 * 仅草稿/未引用图标＝仅平台运营可见（其余返回 404，不泄露存在性）；未注册键 404。
 * 资产按图片渲染：响应带 nosniff＋沙箱 CSP（direct navigation 不执行脚本/不加载外部资源）；
 * SVG 活动内容在写入面已按严格 XML 白名单拒绝（script/事件/style/外部引用/foreignObject）。
 */
@RestController
public class CapabilityIconController {

    private final CapabilityIconService icons;
    private final SessionResolver sessionAuth;
    private final AdminAccountService accounts;

    public CapabilityIconController(
            CapabilityIconService icons, SessionResolver sessionAuth, AdminAccountService accounts) {
        this.icons = icons;
        this.sessionAuth = sessionAuth;
        this.accounts = accounts;
    }

    /** 图标上传（multipart image）：类型/尺寸/体积校验→落 icons/ 相对键＋注册→回 icon_key。 */
    @PostMapping("/api/v1/admin/capability-icons")
    Map<String, Object> upload(@RequestParam("file") MultipartFile file) {
        return Map.of("icon_key", icons.upload(file));
    }

    /** 图标资产读取面（登录态；已发布消费面可读，草稿引用仅运营）。 */
    @GetMapping("/api/v1/capability-icons/{key}")
    ResponseEntity<byte[]> asset(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("key") String key) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        icons.find(key).orElseThrow(() -> new ApiException(
                ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND, "图标不存在：" + key));
        if (!icons.publishedReference(key)
                && !accounts.hasOperatorRole(principal.accountId())) {
            // 仅草稿/未引用：仅运营可见；对消费面按不存在处理（不泄露存在性）
            throw new ApiException(
                    ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND, "图标不存在：" + key);
        }
        CapabilityIconService.IconAsset asset = icons.asset(key);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(asset.contentType()))
                .header(HttpHeaders.CACHE_CONTROL, "private, max-age=300")
                .header("X-Content-Type-Options", "nosniff")
                // 读取面沙箱（R1）：直接打开图标 URL 时禁脚本/外部资源加载
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .body(asset.content());
    }
}