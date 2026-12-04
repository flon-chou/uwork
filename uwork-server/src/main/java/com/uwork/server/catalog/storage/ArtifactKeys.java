package com.uwork.server.catalog.storage;

/** 制品键校验（两后端共用）：拒空键、绝对路径、反斜杠、盘符与 '.'/'..'/空路径段。 */
public final class ArtifactKeys {

    private ArtifactKeys() {
    }

    public static String requireValid(String key) {
        if (key == null || key.isBlank()) {
            throw new IllegalArgumentException("制品键不能为空");
        }
        if (key.startsWith("/") || key.contains("\\") || key.contains(":")) {
            throw new IllegalArgumentException("制品键含非法字符：" + key);
        }
        for (String segment : key.split("/", -1)) {
            if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment)) {
                throw new IllegalArgumentException("制品键含非法路径段：" + key);
            }
        }
        return key;
    }
}