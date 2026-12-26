package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.modelgateway.adapter.model.ModelDefaultsDO;
import com.uwork.server.common.ModelPurpose;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * 平台级默认模型配置（ADR-034 / §9.11 与 2026-12 纠正版）：版本化写入、写审计；客户端只读当前生效值。
 * 默认项按模型描述 purpose/profile 校验：记忆=CHAT、向量=EMBEDDING、重排=RERANK；unknown 一律拒绝；
 * 请求字段可空＝未配置（不校验就绪）。
 */
@Service
public class ModelDefaultsService {

    private static final Set<String> FIELDS =
            Set.of("memory_model_id", "embedding_model_id", "rerank_model_id", "decision_model_id");

    private final ModelDefaultsRepository repository;
    private final ModelCatalogService models;
    private final AuditPort audit;

    public ModelDefaultsService(
            ModelDefaultsRepository repository, ModelCatalogService models, AuditPort audit) {
        this.repository = repository;
        this.models = models;
        this.audit = audit;
    }

    /** 当前生效视图；无行＝未配置（version=0，模型字段与 updated_at 为 null）。 */
    public Map<String, Object> view() {
        return toView(repository.findLatest().orElse(null));
    }

    @Transactional
    public Map<String, Object> update(JsonNode body, String operatorId) {
        if (body == null || !body.isObject()) {
            throw rejected("请求体必须是 JSON 对象");
        }
        for (String field : body.propertyNames()) {
            if (!FIELDS.contains(field)) {
                throw rejected("请求含未登记字段：" + field);
            }
        }
        String memoryModelId = parseModelId(body, "memory_model_id");
        String embeddingModelId = parseModelId(body, "embedding_model_id");
        String rerankModelId = parseModelId(body, "rerank_model_id");
        String decisionModelId = parseModelId(body, "decision_model_id");
        if (memoryModelId != null) {
            models.requireDefaultReady(memoryModelId, ModelPurpose.CHAT, BillingProfile.CHAT_TOKEN);
        }
        if (embeddingModelId != null) {
            models.requireDefaultReady(embeddingModelId, ModelPurpose.EMBEDDING, BillingProfile.EMBEDDING_INPUT);
        }
        if (rerankModelId != null) {
            models.requireDefaultReady(rerankModelId, ModelPurpose.RERANK, BillingProfile.RERANK_INPUT);
        }
        if (decisionModelId != null) {
            models.requireDefaultReady(decisionModelId, ModelPurpose.DECISION, BillingProfile.DECISION_INPUT);
        }
        ModelDefaultsDO before = repository.findLatest().orElse(null);
        int nextVersion = (before == null ? 0 : before.version()) + 1;
        try {
            repository.insert(nextVersion, memoryModelId, embeddingModelId, rerankModelId,
                    decisionModelId, operatorId);
        } catch (DuplicateKeyException e) {
            throw new ApiException(ApiError.MODEL_DEFAULTS_VERSION_CONFLICT, HttpStatus.CONFLICT,
                    "默认模型配置版本冲突（他人已更新，请刷新后重试）");
        }
        ModelDefaultsDO stored = repository.findLatest()
                .orElseThrow(() -> new IllegalStateException("默认模型配置版本写入后未回读"));
        audit.write("admin.model-defaults.updated", "model_defaults", String.valueOf(stored.version()),
                snapshot(before), snapshot(stored));
        return toView(stored);
    }

    private static String parseModelId(JsonNode body, String field) {
        JsonNode value = body.path(field);
        if (value.isMissingNode() || value.isNull()) {
            return null;
        }
        if (!value.isTextual() || value.asText().isBlank()) {
            throw rejected(field + " 必须是非空字符串或 null");
        }
        return value.asText();
    }

    private Map<String, Object> toView(ModelDefaultsDO row) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("version", row == null ? 0 : row.version());
        view.put("memory_model_id", row == null ? null : row.memoryModelId());
        view.put("embedding_model_id", row == null ? null : row.embeddingModelId());
        view.put("rerank_model_id", row == null ? null : row.rerankModelId());
        view.put("decision_model_id", row == null ? null : row.decisionModelId());
        view.put("decision_model", decisionStatus(row == null ? null : row.decisionModelId()));
        view.put("updated_at", row == null ? null : row.createdAt());
        return view;
    }

    private Map<String, Object> decisionStatus(String modelId) {
        Map<String, Object> status = new LinkedHashMap<>();
        if (modelId == null) {
            status.put("model_id", null);
            status.put("source", null);
            status.put("available", false);
            status.put("reason", "账号级默认决策模型未配置");
            return status;
        }
        status.put("model_id", modelId);
        status.put("source", "platform");
        var found = models.findSnapshot(modelId);
        if (found.isEmpty()) {
            status.put("available", false);
            status.put("reason", "模型不在平台目录");
            return status;
        }
        var snapshot = found.get();
        boolean available = "ready".equals(snapshot.defaultState()) && snapshot.descriptor().isKnown();
        status.put("available", available);
        status.put("reason", available ? null : snapshot.defaultReason());
        return status;
    }

    private static Map<String, Object> snapshot(ModelDefaultsDO row) {
        Map<String, Object> snapshot = new LinkedHashMap<>();
        snapshot.put("version", row == null ? 0 : row.version());
        snapshot.put("memory_model_id", row == null ? null : row.memoryModelId());
        snapshot.put("embedding_model_id", row == null ? null : row.embeddingModelId());
        snapshot.put("rerank_model_id", row == null ? null : row.rerankModelId());
        snapshot.put("decision_model_id", row == null ? null : row.decisionModelId());
        return snapshot;
    }

    private static ApiException rejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }
}
