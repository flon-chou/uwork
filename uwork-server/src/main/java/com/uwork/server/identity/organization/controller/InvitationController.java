package com.uwork.server.identity.organization.controller;

import com.uwork.server.identity.organization.service.InvitationService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;

/**
 * 邀请端点（§7.8 Q-1 登记：列表/创建（单个＋CSV）/重发/撤销/接受；受控落地页 P-7）。
 * 重发/撤销为登录态管理端点；接受为登录态被邀侧端点；落地页公开无登录态。
 */
@RestController
public class InvitationController {

    private final SessionResolver sessionAuth;
    private final InvitationService invitations;

    public InvitationController(SessionResolver sessionAuth, InvitationService invitations) {
        this.sessionAuth = sessionAuth;
        this.invitations = invitations;
    }

    @GetMapping("/api/v1/organizations/{id}/invitations")
    Map<String, Object> list(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return invitations.list(principal(authorization), id);
    }

    /** 单个创建（JSON）：US-ENT-02。 */
    @PostMapping(
            path = "/api/v1/organizations/{id}/invitations",
            consumes = MediaType.APPLICATION_JSON_VALUE)
    Map<String, Object> create(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestBody JsonNode body) {
        SessionPrincipal actor = principal(authorization);
        return invitations.create(
                actor, id, textOrNull(body, "email"), textOrNull(body, "role"));
    }

    /** CSV 批量（multipart）：US-ENT-03；逐行校验、失败清单。 */
    @PostMapping(
            path = "/api/v1/organizations/{id}/invitations",
            consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    Map<String, Object> importCsv(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestPart("file") MultipartFile file) throws Exception {
        return invitations.importCsv(principal(authorization), id, file.getBytes());
    }

    @PostMapping("/api/v1/invitations/{token}/resend")
    Map<String, Object> resend(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("token") String token) {
        return invitations.resend(principal(authorization), token);
    }

    @DeleteMapping("/api/v1/invitations/{token}")
    Map<String, Object> revoke(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("token") String token) {
        return invitations.revoke(principal(authorization), token);
    }

    @PostMapping("/api/v1/invitations/{token}/accept")
    Map<String, Object> accept(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("token") String token) {
        return invitations.accept(principal(authorization), token);
    }

    /** 受控落地页（P-7）：公开无登录态；唤起仅携 token、不携凭证；无客户端降级下载引导。 */
    @GetMapping(value = "/invite/{token}", produces = "text/html;charset=UTF-8")
    ResponseEntity<String> landing(@PathVariable("token") String token) {
        if (!invitations.landingAvailable(token)) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .contentType(org.springframework.http.MediaType.parseMediaType(
                            "text/html;charset=UTF-8"))
                    .body("<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
                            + "<title>UWork 邀请</title></head><body><h2>邀请不存在或已失效</h2>"
                            + "<p>请联系组织管理员重新发送邀请。</p></body></html>");
        }
        String page = """
                <!DOCTYPE html>
                <html lang="zh-CN"><head><meta charset="utf-8"><title>UWork 组织邀请</title></head>
                <body><h2>您收到 UWork 组织邀请</h2>
                <p><a href="uwork://invite?token=__TOKEN__">打开 UWork 客户端接受邀请</a></p>
                <p>未安装客户端？<a href="https://uwork.example/download">下载 UWork</a>（安装后回到本页点击上方链接）。</p>
                <p>本页面不承载账号凭据；会话仅在客户端内建立。</p>
                </body></html>
                """
                .replace("__TOKEN__", token);
        return ResponseEntity.ok()
                .contentType(org.springframework.http.MediaType.parseMediaType(
                        "text/html;charset=UTF-8"))
                .body(page);
    }

    private SessionPrincipal principal(String authorization) {
        return sessionAuth.resolve(authorization);
    }

    private String textOrNull(JsonNode body, String field) {
        JsonNode node = body.path(field);
        return node.isMissingNode() || node.isNull() ? null : node.asString();
    }
}
