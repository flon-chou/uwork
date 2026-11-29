package com.uwork.server.identity.device.controller;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.identity.device.dto.DeviceRegisterRequest;
import com.uwork.server.identity.device.model.DeviceDO;
import com.uwork.server.identity.device.service.DeviceService;
import java.util.Base64;
import java.util.Map;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/**
 * 设备注册（POST /api/v1/devices；§7.14 完整协议）：登录态；云端校验指纹＝SHA-256(公钥 DER)
 * 后生成 short_id 返回 device_id，并把当前登录会话绑定该设备（§2.7.1「桌面会话必填」）。
 * 核心流程在 DeviceService（包结构整改 T3：控制器只做输入校验与装配，不直用仓库）。
 */
@RestController
public class DeviceController {

    private final SessionResolver sessionAuth;
    private final DeviceService deviceService;

    public DeviceController(SessionResolver sessionAuth, DeviceService deviceService) {
        this.sessionAuth = sessionAuth;
        this.deviceService = deviceService;
    }

    @PostMapping("/api/v1/devices")
    Map<String, Object> register(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody DeviceRegisterRequest request) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        byte[] publicKeyDer;
        try {
            publicKeyDer = Base64.getDecoder().decode(request.public_key());
        } catch (Exception e) {
            throw new IllegalArgumentException("public_key 必须是公钥 DER 的 base64");
        }
        String computed = DigestUtil.sha256Hex(publicKeyDer);
        String claimed = request.public_key_fingerprint() == null
                ? null
                : request.public_key_fingerprint().toLowerCase();
        if (claimed == null || claimed.length() != 64 || !claimed.matches("[0-9a-f]{64}")
                || !claimed.equals(computed)) {
            throw new IllegalArgumentException("public_key_fingerprint 与公钥本体不一致（SHA-256 DER hex64）");
        }
        DeviceDO device = deviceService.registerOrReadback(
                principal.accountId(), claimed, request.name(), request.platform());
        deviceService.bindSession(principal.authSessionId(), device.id());
        return Map.of("device_id", device.id(), "status", device.status());
    }
}
