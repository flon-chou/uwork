package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.modelgateway.adapter.service.ModelAdapterService;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import cn.hutool.core.util.StrUtil;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 模型业务默认值发布：只维护上架状态与默认思考档（默认窗口 tokens 由系统按 context_size 计算）。 */
@Service
public class OverlayAdminService {

    private static final Set<String> LEVELS = Set.of("off", "low", "medium", "high", "max");

    private final OverlayRepository overlays;
    private final ModelAdapterService models;
    private final AuditPort audit;

    public OverlayAdminService(OverlayRepository overlays, ModelAdapterService models, AuditPort audit) {
        this.overlays = overlays;
        this.models = models;
        this.audit = audit;
    }

    @Transactional
    public OverlayDO publish(
            String modelId,
            Boolean isAvailable,
            String defaultLevel,
            String displayName,
            boolean displayNamePresent) {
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
        OverlayDO existing = overlays.find(modelId).orElse(null);
        String nextDisplayName = existing == null ? null : existing.displayName();
        if (displayNamePresent) {
            String trimmed = StrUtil.trimToEmpty(displayName);
            if (trimmed.isEmpty()) {
                nextDisplayName = null;
            } else if (trimmed.length() > 96
                    || trimmed.chars().anyMatch(Character::isISOControl)) {
                throw rejected("display_name 须为 1–96 字符且不含控制字符");
            } else {
                nextDisplayName = trimmed;
            }
        }
        Map<String, Object> before = existing == null ? null : changes(
                existing.isAvailable(), existing.defaultLevel(), existing.displayName());
        OverlayDO row = new OverlayDO(
                modelId, isAvailable, defaultLevel, nextDisplayName, null);
        overlays.upsert(row);
        audit.write(
                "admin.model.defaults.updated",
                "model_overlay",
                modelId,
                before,
                changes(row.isAvailable(), row.defaultLevel(), row.displayName()));
        return row;
    }

    private static Map<String, Object> changes(
            boolean isAvailable, String defaultLevel, String displayName) {
        Map<String, Object> changes = new LinkedHashMap<>();
        changes.put("is_available", isAvailable);
        changes.put("default_level", defaultLevel);
        changes.put("display_name", displayName);
        return changes;
    }

    private static ApiException rejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }
}
