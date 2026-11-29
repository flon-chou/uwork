package com.uwork.server.modelgateway.adapter.model;

import java.util.List;
import java.util.Map;

/** 代码拥有的模型族展示、窗口与思考适配元数据。 */
public record ModelAdapterMetadata(
        String modelId,
        String label,
        String provider,
        long contextSize,
        List<String> supportedLevels,
        String defaultLevel,
        Map<String, Object> levelMap,
        boolean thinkingIneffectiveRisk) {}
