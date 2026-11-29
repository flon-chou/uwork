package com.uwork.server.identity.device.dto;

/** 设备注册请求（POST /api/v1/devices；§7.14：公钥 DER base64＋指纹 hex64，登录态）。 */
public record DeviceRegisterRequest(
        String name, String platform, String public_key, String public_key_fingerprint) {}
