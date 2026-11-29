package com.uwork.server.identity.organization.service;

import cn.hutool.crypto.digest.DigestUtil;
import java.security.SecureRandom;
import java.util.Base64;
import org.springframework.stereotype.Service;

/**
 * 邀请 token 生成与哈希（计划 T04；P-3：32 字节随机、库存 SHA-256、明文仅入邮件链接，
 * 不落库不落日志——uq_invitation_token 唯一键即哈希列）。
 */
@Service
public class InvitationTokenService {

    private static final SecureRandom RANDOM = new SecureRandom();

    /** 生成 32 字节随机 token（base64url，43 字符）＋其 SHA-256 库存哈希。 */
    public record Issued(String plaintext, String hash) {}

    public Issued issue() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String plaintext = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        return new Issued(plaintext, DigestUtil.sha256Hex(plaintext));
    }

    public String hashOf(String plaintext) {
        return DigestUtil.sha256Hex(plaintext);
    }
}
