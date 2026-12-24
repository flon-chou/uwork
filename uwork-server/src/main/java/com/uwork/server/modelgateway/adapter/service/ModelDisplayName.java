package com.uwork.server.modelgateway.adapter.service;

/** 模型 ID 自动显示名：去掉供应商标识前缀后，按 ASCII 分隔符分段，仅调整 ASCII 字母大小写。 */
public final class ModelDisplayName {

    private ModelDisplayName() {}

    public static String of(String modelId) {
        if (modelId == null) {
            return null;
        }
        int start = 0;
        int end = modelId.length();
        while (start < end && isAsciiWhitespace(modelId.charAt(start))) {
            start++;
        }
        while (end > start && isAsciiWhitespace(modelId.charAt(end - 1))) {
            end--;
        }
        String value = modelId.substring(start, end);
        if (value.isEmpty()) {
            return modelId;
        }
        // 平台模型 ID = 供应商标识 + "/" + 上游模型 ID（ADR-028）；自动显示名只取上游模型 ID
        int slash = value.indexOf('/');
        String upstream = slash < 0 ? value : value.substring(slash + 1);
        if (upstream.isEmpty()) {
            return modelId;
        }
        StringBuilder result = new StringBuilder(upstream.length());
        boolean segmentStart = true;
        for (int i = 0; i < upstream.length(); i++) {
            char current = upstream.charAt(i);
            if (current == '-' || current == '_' || current == ' ') {
                result.append(current);
                segmentStart = true;
            } else {
                result.append(segmentStart ? upperAscii(current) : lowerAscii(current));
                segmentStart = false;
            }
        }
        return result.toString();
    }

    private static boolean isAsciiWhitespace(char current) {
        return current == ' ' || (current >= '\t' && current <= '\r');
    }

    private static char upperAscii(char current) {
        return current >= 'a' && current <= 'z' ? (char) (current - ('a' - 'A')) : current;
    }

    private static char lowerAscii(char current) {
        return current >= 'A' && current <= 'Z' ? (char) (current + ('a' - 'A')) : current;
    }
}
