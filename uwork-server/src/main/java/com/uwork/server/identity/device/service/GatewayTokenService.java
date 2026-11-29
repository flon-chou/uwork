package com.uwork.server.identity.device.service;

import com.uwork.server.identity.device.model.GatewayTokenDO;
import com.uwork.server.identity.device.dao.DeviceRepository;
import com.uwork.server.identity.device.dao.GatewayTokenRepository;
import com.uwork.server.identity.device.model.DeviceDO;
import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.identity.device.dto.GatewayTokenIssueRequest;
import com.uwork.server.common.ShortId;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 网关令牌签发与吊销（§6.5.1/§6.9：每设备一个、技术凭证非登录态；吊销即时生效）。 */
@Service
public class GatewayTokenService {

    private static final SecureRandom RANDOM = new SecureRandom();

    private final SessionResolver sessionAuth;
    private final GatewayTokenRepository tokens;
    private final DeviceRepository devices;

    public GatewayTokenService(
            SessionResolver sessionAuth, GatewayTokenRepository tokens, DeviceRepository devices) {
        this.sessionAuth = sessionAuth;
        this.tokens = tokens;
        this.devices = devices;
    }

    public IssuedToken issue(String authorization, GatewayTokenIssueRequest request) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        DeviceDO device = devices
                .findById(request.device_id())
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.NOT_FOUND, "设备不存在"));
        if (principal.deviceId() == null || !principal.deviceId().equals(device.id())) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.FORBIDDEN,
                    "登录会话绑定设备与请求设备不一致");
        }
        if (!principal.accountId().equals(device.accountId())) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.FORBIDDEN, "设备不属于当前账号");
        }
        if (!"active".equals(device.status())) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.FORBIDDEN, "设备已吊销");
        }
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        String id = ShortId.next();
        tokens.insert(id, device.id(), DigestUtil.sha256Hex(token), "{}");
        return new IssuedToken(id, device.id(), token);
    }

    public Map<String, Object> revoke(String authorization, String tokenId) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        GatewayTokenDO row = tokens
                .findById(tokenId)
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.NOT_FOUND, "令牌不存在"));
        DeviceDO device = devices.findById(row.deviceId()).orElse(null);
        if (device == null || !principal.accountId().equals(device.accountId())) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.FORBIDDEN, "令牌不属于当前账号");
        }
        tokens.revoke(tokenId);
        return Map.of("id", tokenId, "status", "revoked");
    }

    public record IssuedToken(String id, String device_id, String token) {}
}
