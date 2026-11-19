package com.uwork.server.gateway;

import tools.jackson.databind.JsonNode;
import com.uwork.server.audit.AuditService;
import java.math.BigDecimal;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Service;

/** 覆盖层发布（US-PLT-06 后端半边；§9.2 四类覆盖：可用性/价格指针外的展示与默认档；能力以官方卡为准）。 */
@Service
public class OverlayAdminService {

    private static final Set<String> LEVELS = Set.of("off", "low", "medium", "high", "max");

    private final OverlayRepository overlays;
    private final AuditService audit;

    public OverlayAdminService(OverlayRepository overlays, AuditService audit) {
        this.overlays = overlays;
        this.audit = audit;
    }

    public OverlayRepository.OverlayRow publish(
            String modelId,
            Boolean isAvailable,
            String displayGroup,
            Integer sortOrder,
            String defaultLevel,
            BigDecimal defaultWindowRatio,
            JsonNode levelMap,
            Boolean thinkingIneffectiveRisk) {
        if (modelId == null || modelId.isBlank()) {
            throw new IllegalArgumentException("model_id 必须是非空字符串");
        }
        if (defaultLevel != null && !LEVELS.contains(defaultLevel)) {
            throw new IllegalArgumentException("default_level 仅允许 off/low/medium/high/max");
        }
        if (defaultWindowRatio != null
                && (defaultWindowRatio.signum() <= 0 || defaultWindowRatio.compareTo(BigDecimal.ONE) > 0)) {
            throw new IllegalArgumentException("default_window_ratio 必须在 (0, 1] 内");
        }
        if (levelMap != null && !levelMap.isObject()) {
            throw new IllegalArgumentException("level_map 必须是 JSON 对象");
        }
        OverlayRepository.OverlayRow row = new OverlayRepository.OverlayRow(
                modelId,
                isAvailable == null || isAvailable,
                displayGroup,
                sortOrder == null ? 0 : sortOrder,
                defaultLevel == null ? "medium" : defaultLevel,
                defaultWindowRatio == null ? new BigDecimal("0.50") : defaultWindowRatio,
                levelMap == null ? "{}" : levelMap.toString(),
                thinkingIneffectiveRisk != null && thinkingIneffectiveRisk,
                null);
        overlays.upsert(row);
        audit.append(
                "admin.overlay.published",
                "admin",
                "",
                Map.of(
                        "model_id", modelId,
                        "is_available", row.isAvailable(),
                        "default_level", row.defaultLevel()));
        return row;
    }
}
