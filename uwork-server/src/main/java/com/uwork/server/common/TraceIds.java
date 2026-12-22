package com.uwork.server.common;

import java.security.SecureRandom;
import java.util.regex.Pattern;

/** 日志关联标识 trace_id（软件设计 §12.3.2：唯一形态 tr + 10 位 [a-z2-7]，只在入口边界生成）。 */
public final class TraceIds {

    private static final Pattern PATTERN = Pattern.compile("^tr[a-z2-7]{10}$");
    private static final String PREFIX = "tr";
    private static final String ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
    private static final SecureRandom RANDOM = new SecureRandom();

    private TraceIds() {}

    public static boolean isValid(String value) {
        return value != null && PATTERN.matcher(value).matches();
    }

    public static String generate() {
        StringBuilder sb = new StringBuilder(12).append(PREFIX);
        for (int i = 0; i < 10; i++) {
            sb.append(ALPHABET.charAt(RANDOM.nextInt(32)));
        }
        return sb.toString();
    }
}
