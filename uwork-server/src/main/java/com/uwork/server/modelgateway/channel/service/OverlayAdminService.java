package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.adapter.service.ModelAdapterService;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 模型业务默认值发布：只维护上架状态与默认思考档（默认窗口 tokens 由系统按 context_size 计算）。 */
@Service
public class OverlayAdminService {

    private static final Set<String> LEVELS = Set.of("off", "low", "medium", "high", "max");

    private final OverlayRepository overlays;
    private final ModelAdapterService models;
    private final OperatorAuditWriter audit;

    public OverlayAdminService(OverlayRepository overlays, ModelAdapterService models, OperatorAuditWriter audit) {
        this.overlays = overlays;
        this.models = models;
        this.audit = audit;
    }

    public OverlayRepository.OverlayRow publish(String modelId, Boolean isAvailable, String defaultLevel) {
        if (modelId == null || modelId.isBlank()) {
            throw rejected("model_id 必须是非空字符串");
        }
        if (isAvailable == null) {
            throw rejected("is_available 必须是布尔值");
        }
        if (defaultLevel == null || !LEVELS.contains(defaultLevel)) {
            throw rejected("default_level 仅允许 off/low/medium/high/max");
        }
        models.metadata(modelId).ifPresent(metadata -> {
            if (!metadata.supportedLevels().contains(defaultLevel)) {
                throw rejected("default_level 不在模型真实支持档位内：" + modelId);
            }
        });
        Map<String, Object> before = overlays.find(modelId)
                .map(existing -> Map.<String, Object>of(
                        "is_available", existing.isAvailable(),
                        "default_level", existing.defaultLevel()))
                .orElse(null);
        OverlayRepository.OverlayRow row = new OverlayRepository.OverlayRow(
                modelId, isAvailable, defaultLevel, null);
        overlays.upsert(row);
        audit.write(
                "admin.model.defaults.updated",
                "model_overlay",
                modelId,
                before,
                Map.of(
                        "is_available", row.isAvailable(),
                        "default_level", row.defaultLevel()));
        return row;
    }

    private static ApiException rejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }
}
