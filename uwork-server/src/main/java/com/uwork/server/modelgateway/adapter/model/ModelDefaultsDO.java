package com.uwork.server.modelgateway.adapter.model;

import java.time.Instant;

/** 平台级默认模型配置版本行（system_model_defaults；最新行即当前生效配置；无行＝未配置，§2.7.1）。 */
public record ModelDefaultsDO(
        int version,
        String memoryModelId,
        String embeddingModelId,
        String rerankModelId,
        String decisionModelId,
        String updatedBy,
        Instant createdAt) {}
