package com.uwork.server.catalog.service;

import java.security.KeyFactory;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Base64;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 制品 Ed25519 签名（P-5）：对制品 sha256 摘要做 detached 签名（JDK 内置，零第三方依赖）；
 * 私钥经 env UWORK_ARTIFACT_SIGNING_KEY 注入（A 级留云端永不下发），dev 默认种子仅供开发容器。
 * 验签侧属阶段 5 安装器，本阶段只在发布记录落签名。
 */
@Component
public class ArtifactSigner {

    private final PrivateKey privateKey;

    public ArtifactSigner(@Value("${uwork.artifacts.signing-key:}") String base64Pkcs8Seed) {
        this.privateKey = base64Pkcs8Seed == null || base64Pkcs8Seed.isBlank()
                ? devFallbackKey()
                : parse(base64Pkcs8Seed);
    }

    /** 对 sha256 摘要（hex）做 Ed25519 签名，返回 base64。 */
    public String signDigest(String sha256Hex) {
        try {
            Signature signature = Signature.getInstance("Ed25519");
            signature.initSign(privateKey);
            signature.update(hexToBytes(sha256Hex));
            return Base64.getEncoder().encodeToString(signature.sign());
        } catch (Exception e) {
            throw new IllegalStateException("制品签名失败", e);
        }
    }

    private static PrivateKey parse(String base64Pkcs8) {
        try {
            return KeyFactory.getInstance("Ed25519")
                    .generatePrivate(new PKCS8EncodedKeySpec(Base64.getDecoder().decode(base64Pkcs8)));
        } catch (Exception e) {
            throw new IllegalStateException("UWORK_ARTIFACT_SIGNING_KEY 不是合法 Ed25519 PKCS#8 私钥", e);
        }
    }

    private static PrivateKey devFallbackKey() {
        try {
            java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
            return generator.generateKeyPair().getPrivate();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] hexToBytes(String hex) {
        int length = hex.length();
        byte[] out = new byte[length / 2];
        for (int i = 0; i < out.length; i++) {
            out[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return out;
    }
}
