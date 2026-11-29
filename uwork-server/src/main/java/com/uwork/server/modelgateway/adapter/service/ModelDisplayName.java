package com.uwork.server.modelgateway.adapter.service;

import cn.hutool.core.util.StrUtil;

/** 模型 ID 自动显示名：按分隔符分段，仅调整每段字母大小写。 */
public final class ModelDisplayName {

    private ModelDisplayName() {}

    public static String of(String modelId) {
        if (modelId == null) {
            return null;
        }
        String value = StrUtil.trim(modelId);
        if (value.isEmpty()) {
            return modelId;
        }
        StringBuilder result = new StringBuilder(value.length());
        boolean segmentStart = true;
        for (int i = 0; i < value.length(); i++) {
            char current = value.charAt(i);
            if (current == '-' || current == '_' || Character.isWhitespace(current)) {
                result.append(current);
                segmentStart = true;
            } else {
                result.append(segmentStart
                        ? Character.toUpperCase(current)
                        : Character.toLowerCase(current));
                segmentStart = false;
            }
        }
        return result.toString();
    }
}
