package com.uwork.server.common;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.argon2.Argon2PasswordEncoder;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;

/** Argon2id 密码哈希与强度规则（软件设计 §7.5：64MB/3 轮/4 线程；≥10 字符、禁纯数字纯字母、弱口令表）。 */
public final class PasswordHasher {

    // Argon2PasswordEncoder 构造顺序为 saltLength/hashLength/parallelism/memory/iterations
    private static final Argon2PasswordEncoder ENCODER =
            new Argon2PasswordEncoder(16, 32, 4, 65536, 3);

    private static final Set<String> WEAK_PASSWORDS = Set.of(
            "password",
            "password1",
            "password123",
            "1234567890",
            "qwertyuiop",
            "1111111111",
            "0000000000",
            "letmein1234",
            "iloveyou1",
            "admin12345",
            "welcome123",
            "uwork2026",
            "asdfghjklz",
            "1q2w3e4r5t",
            "qazwsxedcr",
            "abc1234567",
            "a123456789",
            "p@ssw0rd12",
            "passw0rd12",
            "abcd123456",
            "1234qwer56",
            "sunshine1",
            "princess1",
            "football12");

    private PasswordHasher() {}

    public static String encode(String raw) {
        validateStrength(raw);
        return ENCODER.encode(raw);
    }

    public static boolean verify(String raw, String hash) {
        if (raw == null || hash == null) {
            return false;
        }
        return ENCODER.matches(raw, hash);
    }

    /** 强度校验：违规即抛 400 WEAK_PASSWORD（注册与重置共用，软件设计 §7.5）。 */
    public static void validateStrength(String raw) {
        List<String> violations = new ArrayList<>();
        if (raw == null || raw.length() < 10) {
            violations.add("至少 10 个字符");
        } else {
            if (raw.matches("[0-9]+")) {
                violations.add("不能是纯数字");
            }
            if (raw.matches("[a-zA-Z]+")) {
                violations.add("不能是纯字母");
            }
            if (WEAK_PASSWORDS.contains(raw.toLowerCase(Locale.ROOT))) {
                violations.add("为常见弱口令");
            }
        }
        if (!violations.isEmpty()) {
            throw new ApiException(
                    ApiError.WEAK_PASSWORD, HttpStatus.BAD_REQUEST,
                    "密码强度不足：" + String.join("、", violations));
        }
    }
}
