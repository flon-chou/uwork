package com.uwork.server.identity.device;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.auth.AuthSessionRepository;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.identity.device.dto.DeviceRegisterRequest;
import com.uwork.server.common.ShortId;
import java.util.Base64;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/**
 * 设备注册（POST /api/v1/devices；§7.14 完整协议）：登录态；云端校验指纹＝SHA-256(公钥 DER)
 * 后生成 short_id 返回 device_id，并把当前登录会话绑定该设备（§2.7.1「桌面会话必填」）。
 */
@RestController
public class DeviceController {

    private final SessionResolver sessionAuth;
    private final DeviceRepository devices;
    private final AuthSessionRepository sessions;

    public DeviceController(
            SessionResolver sessionAuth, DeviceRepository devices, AuthSessionRepository sessions) {
        this.sessionAuth = sessionAuth;
        this.devices = devices;
        this.sessions = sessions;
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
        // 幂等：同账号同指纹已注册则回读既有设备行（§7.14 同设备重装场景）；
        // 吊销不复活（T03/§7.14）：revoked 行拒绝回读、拒绝新建（换新密钥重新登记）
        DeviceRepository.DeviceRow existing = devices
                .findByAccountAndFingerprint(principal.accountId(), claimed)
                .orElse(null);
        if (existing != null && "revoked".equals(existing.status())) {
            throw new ApiException(
                    ApiError.DEVICE_REVOKED,
                    HttpStatus.CONFLICT,
                    "该设备已被吊销，不能重新登记；请使用新设备密钥");
        }
        DeviceRepository.DeviceRow row = existing != null
                ? existing
                : devices.insert(
                        ShortId.next(),
                        principal.accountId(),
                        claimed,
                        request.name(),
                        request.platform());
        sessions.bindDevice(principal.authSessionId(), row.id());
        return Map.of("device_id", row.id(), "status", row.status());
    }
}
