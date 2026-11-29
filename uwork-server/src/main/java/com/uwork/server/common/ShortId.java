package com.uwork.server.common;

import java.security.SecureRandom;
import java.util.regex.Pattern;

/** 短 ID 生成（软件设计 §2.3：加密安全随机 60bit → base32 小写 12 字符，冲突靠 UNIQUE 兜底重生成）。 */
public final class ShortId {

    private static final Pattern PATTERN = Pattern.compile("^[a-z2-7]{12}$");
    private static final String ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
    private static final SecureRandom RANDOM = new SecureRandom();

    private ShortId() {}

    public static String next() {
        StringBuilder sb = new StringBuilder(12);
        for (int i = 0; i < 12; i++) {
            sb.append(ALPHABET.charAt(RANDOM.nextInt(32)));
        }
        return sb.toString();
    }

    public static boolean isValid(String value) {
        return value != null && PATTERN.matcher(value).matches();
    }
}
