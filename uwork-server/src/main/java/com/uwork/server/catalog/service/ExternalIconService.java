package com.uwork.server.catalog.service;

import cn.hutool.core.util.StrUtil;
import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.model.CapabilityDO;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * 第三方条目图标登记服务（§3.17 2026-12-05 裁定；V16 映射表）：
 * 仅导入/同步写映射——字节经 {@link CapabilityIconService} 校验/规范化后 base64 入库（V17 不落盘），
 * 同 source+external_id 已有键复用；刷新同哈希复用、异哈希重注册。
 * 浏览直显上游 icon_url，本服务不参与浏览取图（零下载）。
 */
@Service
public class ExternalIconService {

    private static final Logger LOG = LoggerFactory.getLogger(ExternalIconService.class);

    private final CapabilityRepository capabilities;
    private final CapabilityIconService icons;

    public ExternalIconService(CapabilityRepository capabilities, CapabilityIconService icons) {
        this.capabilities = capabilities;
        this.icons = icons;
    }

    /**
     * 读取已登记条目图标键：映射表命中且资产存在即返回；否则回退能力级 icon_key 并懒补映射。
     * 资产缺失的陈旧映射视为未登记（后续重新取图覆盖）。
     */
    public Optional<String> findRegistered(String sourceType, String externalId) {
        if (StrUtil.isBlank(sourceType) || StrUtil.isBlank(externalId)) {
            return Optional.empty();
        }
        Optional<String> mapped = capabilities.findExternalIcon(sourceType, externalId)
                .filter(key -> icons.find(key).isPresent());
        if (mapped.isPresent()) {
            return mapped;
        }
        Optional<String> capabilityIcon = capabilities
                .findCapabilityBySource(sourceType, externalId)
                .map(CapabilityDO::iconKey)
                .filter(StrUtil::isNotBlank)
                .filter(key -> icons.find(key).isPresent());
        capabilityIcon.ifPresent(key -> {
            try {
                capabilities.upsertExternalIcon(sourceType, externalId, key);
            } catch (RuntimeException e) {
                // 懒补映射失败不影响本次展示/导入复用（键仍有效）
                LOG.debug("条目图标映射补写失败：source={}, externalId={}", sourceType, externalId);
            }
        });
        return capabilityIcon;
    }

    /**
     * 导入侧登记（须在调用方业务事务内）：注册已下载字节并写映射；
     * 注册校验失败向上抛出，由调用方按 warning 降级。
     */
    public String registerImported(String sourceType, String externalId, byte[] bytes) {
        try {
            String iconKey = icons.registerSynced(bytes);
            capabilities.upsertExternalIcon(sourceType, externalId, iconKey);
            return iconKey;
        } catch (RuntimeException e) {
            // D-1：同步取图失败必须可观测（含来源/条目/异常类名），调用方仍按图标可选降级
            LOG.warn("同步图标登记失败：source={}, externalId={}, 原因={}",
                    sourceType, externalId, e.getClass().getSimpleName());
            throw e;
        }
    }

    /**
     * 刷新侧登记（须在调用方业务事务内）：字节与现有图标同哈希即复用现有键；
     * 否则注册新资产并改映射。bytes 为空返回 null（由调用方保持原图标）。
     */
    public String refresh(
            String sourceType, String externalId, String existingIconKey, byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            return null;
        }
        // D-1：先按同步 ingestion 口径规范化，再以规范化后内容做 sha256 复用判定
        byte[] normalized;
        try {
            normalized = icons.normalizeSynced(bytes);
        } catch (RuntimeException e) {
            LOG.warn("刷新图标规范化失败：source={}, externalId={}, 原因={}",
                    sourceType, externalId, e.getClass().getSimpleName());
            throw e;
        }
        String sha256 = DigestUtil.sha256Hex(normalized);
        if (StrUtil.isNotBlank(existingIconKey)) {
            Optional<CapabilityRepository.CapabilityIconRow> current = icons.find(existingIconKey);
            if (current.isPresent() && sha256.equals(current.get().sha256())) {
                capabilities.upsertExternalIcon(sourceType, externalId, existingIconKey);
                return existingIconKey;
            }
        }
        return registerImported(sourceType, externalId, normalized);
    }
}