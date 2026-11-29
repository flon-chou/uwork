package com.uwork.server.identity.device.service;

import com.uwork.server.identity.device.dao.DeviceRepository;
import com.uwork.server.identity.device.dao.GatewayTokenRepository;
import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** 网关令牌 → 设备 → 账号；平台出口与 BYOK 出口共用。 */
@Component
public class GatewayTokenAuthenticator {

    public record Device(String accountId, String deviceId) {}

    private final GatewayTokenRepository tokens;
    private final DeviceRepository devices;

    public GatewayTokenAuthenticator(GatewayTokenRepository tokens, DeviceRepository devices) {
        this.tokens = tokens;
        this.devices = devices;
    }

    public Device authenticate(String token) {
        var tokenRow = tokens.findByHash(DigestUtil.sha256Hex(token))
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "网关令牌无效"));
        if (!"active".equals(tokenRow.status())) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "网关令牌已吊销");
        }
        var device = devices.findById(tokenRow.deviceId())
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "网关令牌设备不存在"));
        if (!"active".equals(device.status())) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "设备已吊销");
        }
        return new Device(device.accountId(), device.id());
    }

    /** 鉴权双头：Authorization Bearer 优先，回落 x-api-key。 */
    public static String bearerOrApiKey(String authorization, String apiKey) {
        if (authorization != null && authorization.startsWith("Bearer ")) {
            return authorization.substring("Bearer ".length());
        }
        return apiKey == null || apiKey.isBlank() ? null : apiKey;
    }
}
