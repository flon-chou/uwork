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

/** 模型业务默认值发布：维护上架状态、默认思考档与可空显示名覆盖。 */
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

    /** 先原子建行/取排他锁，再持锁读真实 before、写业务值，最后重读实际行。 */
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
        overlays.ensureRowForUpdate(modelId);
        OverlayDO beforeRow = overlays.findForUpdate(modelId)
                .orElseThrow(() -> new IllegalStateException("模型覆盖建行后无法读取：" + modelId));
        String nextDisplayName = null;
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
        overlays.updateDefaults(modelId, isAvailable, defaultLevel);
        if (displayNamePresent) {
            overlays.updateDisplayName(modelId, nextDisplayName);
        }
        OverlayDO actual = overlays.findForUpdate(modelId)
                .orElseThrow(() -> new IllegalStateException("模型覆盖写入后无法重读：" + modelId));
        Map<String, Object> before = changes(
                beforeRow.isAvailable(), beforeRow.defaultLevel(), beforeRow.displayName());
        audit.write(
                "admin.model.defaults.updated",
                "model_overlay",
                modelId,
                before,
                changes(actual.isAvailable(), actual.defaultLevel(), actual.displayName()));
        return actual;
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
