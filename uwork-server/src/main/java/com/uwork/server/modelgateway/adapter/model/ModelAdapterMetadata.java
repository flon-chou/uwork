package com.uwork.server.modelgateway.adapter.model;

import java.util.List;
import java.util.Map;

/** 代码拥有的模型族窗口与思考适配元数据。 */
public record ModelAdapterMetadata(
        String modelId,
        String provider,
        long contextSize,
        List<String> supportedLevels,
        String defaultLevel,
        Map<String, Object> levelMap,
        boolean thinkingIneffectiveRisk) {}
