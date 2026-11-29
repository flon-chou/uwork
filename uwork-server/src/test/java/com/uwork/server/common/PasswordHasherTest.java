package com.uwork.server.common;

import com.uwork.server.common.PasswordHasher;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.uwork.server.common.ApiException;
import org.junit.jupiter.api.Test;

class PasswordHasherTest {

    @Test
    void encodeVerifyRoundTrip() {
        String hash = PasswordHasher.encode("correct-horse-battery");
        assertTrue(PasswordHasher.verify("correct-horse-battery", hash));
        assertFalse(PasswordHasher.verify("wrong-password-xx", hash));
    }

    @Test
    void hashIsArgon2Encoded() {
        String hash = PasswordHasher.encode("correct-horse-battery");
        assertTrue(hash.startsWith("$argon2id$"), "哈希须为 Argon2id 格式");
    }

    @Test
    void rejectsShorterThanTen() {
        assertWeak("short1ab");
    }

    @Test
    void rejectsDigitsOnly() {
        assertWeak("12345678901");
    }

    @Test
    void rejectsLettersOnly() {
        assertWeak("abcdefghijk");
    }

    @Test
    void rejectsKnownWeakPassword() {
        assertWeak("password123");
    }

    @Test
    void acceptsValidMixedPassword() {
        PasswordHasher.encode("sunny-lane-42");
    }

    private void assertWeak(String raw) {
        try {
            PasswordHasher.encode(raw);
            throw new AssertionError("弱密码应被拒绝: " + raw);
        } catch (ApiException e) {
            // 预期路径
        }
    }
}
