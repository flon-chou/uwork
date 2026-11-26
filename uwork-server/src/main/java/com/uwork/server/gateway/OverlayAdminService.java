package com.uwork.server.gateway;

import com.uwork.server.admin.AdminAuditWriter;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import java.math.BigDecimal;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 模型业务默认值发布：只维护上架状态、默认思考档与窗口比例。 */
@Service
public class OverlayAdminService {

    private static final Set<String> LEVELS = Set.of("off", "low", "medium", "high", "max");
    private static final BigDecimal MIN_WINDOW_RATIO = new BigDecimal("0.30");
    private static final BigDecimal MAX_WINDOW_RATIO = new BigDecimal("0.90");

    private final OverlayRepository overlays;
    private final ModelAdapterService models;
    private final AdminAuditWriter audit;

    public OverlayAdminService(OverlayRepository overlays, ModelAdapterService models, AdminAuditWriter audit) {
        this.overlays = overlays;
        this.models = models;
        this.audit = audit;
    }

    public OverlayRepository.OverlayRow publish(
            String modelId, Boolean isAvailable, String defaultLevel, BigDecimal defaultWindowRatio) {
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
        if (defaultWindowRatio == null
                || defaultWindowRatio.compareTo(MIN_WINDOW_RATIO) < 0
                || defaultWindowRatio.compareTo(MAX_WINDOW_RATIO) > 0) {
            throw rejected("default_window_ratio 必须在 0.30～0.90 内");
        }
        Map<String, Object> before = overlays.find(modelId)
                .map(existing -> Map.<String, Object>of(
                        "is_available", existing.isAvailable(),
                        "default_level", existing.defaultLevel(),
                        "default_window_ratio", existing.defaultWindowRatio()))
                .orElse(null);
        OverlayRepository.OverlayRow row = new OverlayRepository.OverlayRow(
                modelId, isAvailable, defaultLevel, defaultWindowRatio, null);
        overlays.upsert(row);
        audit.write(
                "admin.model.defaults.updated",
                "model_overlay",
                modelId,
                before,
                Map.of(
                        "is_available", row.isAvailable(),
                        "default_level", row.defaultLevel(),
                        "default_window_ratio", row.defaultWindowRatio()));
        return row;
    }

    private static ApiException rejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }
}
