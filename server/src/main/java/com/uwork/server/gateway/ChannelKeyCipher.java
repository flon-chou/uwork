package com.uwork.server.gateway;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 渠道密钥信封加密（软件设计 §6.5.1「密钥管理：云端加密存储」；§6.3.6 厂商密钥只在云端加密存储，永不下端）。
 * 信封结构＝随机数据密钥加密密钥正文，数据密钥再经主密钥 AES-GCM 包裹；主密钥经配置（env）注入。
 * 布局：version(1) + wrapIv(12) + wrappedDek(32+16) + dataIv(12) + ciphertext(+16)。
 */
@Component
public class ChannelKeyCipher {

    private static final int IV_BYTES = 12;
    private static final int GCM_TAG_BITS = 128;
    private static final byte VERSION = 1;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final SecretKey master;

    public ChannelKeyCipher(@Value("${uwork.gateway.master-key}") String base64MasterKey) {
        byte[] key = Base64.getDecoder().decode(base64MasterKey);
        if (key.length != 32) {
            throw new IllegalStateException("uwork.gateway.master-key 须为 32 字节 AES 密钥的 base64");
        }
        this.master = new SecretKeySpec(key, "AES");
    }

    public byte[] encrypt(String plaintext) {
        byte[] dekRaw = new byte[32];
        RANDOM.nextBytes(dekRaw);
        byte[] dataIv = randomIv();
        byte[] cipherText = gcm(new SecretKeySpec(dekRaw, "AES"), dataIv, plaintext.getBytes(StandardCharsets.UTF_8), true);
        byte[] wrapIv = randomIv();
        byte[] wrappedDek = gcm(master, wrapIv, dekRaw, true);
        byte[] out = new byte[1 + IV_BYTES + wrappedDek.length + IV_BYTES + cipherText.length];
        out[0] = VERSION;
        System.arraycopy(wrapIv, 0, out, 1, IV_BYTES);
        System.arraycopy(wrappedDek, 0, out, 1 + IV_BYTES, wrappedDek.length);
        System.arraycopy(dataIv, 0, out, 1 + IV_BYTES + wrappedDek.length, IV_BYTES);
        System.arraycopy(cipherText, 0, out, 1 + IV_BYTES + wrappedDek.length + IV_BYTES, cipherText.length);
        return out;
    }

    public String decrypt(byte[] envelope) {
        if (envelope == null || envelope.length < 1 + IV_BYTES + 48 + IV_BYTES || envelope[0] != VERSION) {
            throw new IllegalArgumentException("密钥信封格式非法");
        }
        int pos = 1;
        byte[] wrapIv = slice(envelope, pos, IV_BYTES);
        pos += IV_BYTES;
        byte[] wrappedDek = slice(envelope, pos, 48);
        pos += 48;
        byte[] dataIv = slice(envelope, pos, IV_BYTES);
        pos += IV_BYTES;
        byte[] cipherText = slice(envelope, pos, envelope.length - pos);
        byte[] dekRaw = gcm(master, wrapIv, wrappedDek, false);
        byte[] plain = gcm(new SecretKeySpec(dekRaw, "AES"), dataIv, cipherText, false);
        return new String(plain, StandardCharsets.UTF_8);
    }

    private static byte[] gcm(SecretKey key, byte[] iv, byte[] payload, boolean encrypt) {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(encrypt ? Cipher.ENCRYPT_MODE : Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            return cipher.doFinal(payload);
        } catch (Exception e) {
            throw new IllegalStateException("渠道密钥加解密失败", e);
        }
    }

    private static byte[] randomIv() {
        byte[] iv = new byte[IV_BYTES];
        RANDOM.nextBytes(iv);
        return iv;
    }

    private static byte[] slice(byte[] src, int offset, int len) {
        byte[] out = new byte[len];
        System.arraycopy(src, offset, out, 0, len);
        return out;
    }
}
