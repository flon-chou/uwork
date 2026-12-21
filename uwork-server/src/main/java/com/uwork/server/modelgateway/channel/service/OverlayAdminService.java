package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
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

    private static final Set<String> LEVELS = Set.of("low", "medium", "high", "xhigh", "max");

    private final OverlayRepository overlays;
    private final AuditPort audit;
    private final ModelSyncSnapshotService snapshots;

    public OverlayAdminService(OverlayRepository overlays, AuditPort audit, ModelSyncSnapshotService snapshots) {
        this.overlays = overlays;
        this.audit = audit;
        this.snapshots = snapshots;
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
        if (defaultLevel != null && !LEVELS.contains(defaultLevel)) {
            throw rejected("default_level 仅允许 low/medium/high/xhigh/max 或 null");
        }
        if (defaultLevel != null) {
            // 服务层统一校验：非空默认档必须属于模型有效支持档位（直调服务与控制器同一口径）
            java.util.List<String> supported = snapshots.supportedLevels(modelId);
            if (supported == null || !supported.contains(defaultLevel)) {
                throw rejected("default_level 必须属于模型支持档位：" + (supported == null ? "未知" : supported));
            }
        }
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
