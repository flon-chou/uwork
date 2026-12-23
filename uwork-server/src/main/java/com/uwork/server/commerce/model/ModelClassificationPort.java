package com.uwork.server.commerce.model;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;

public interface ModelClassificationPort {

    ModelClassification classify(String modelId);

    /** 批量分类：默认逐项回退，实现可一次读出渠道目录与快照避免 N+1。 */
    default Map<String, ModelClassification> classifyAll(Collection<String> modelIds) {
        Map<String, ModelClassification> result = new LinkedHashMap<>();
        for (String modelId : modelIds) {
            result.put(modelId, classify(modelId));
        }
        return result;
    }
}
