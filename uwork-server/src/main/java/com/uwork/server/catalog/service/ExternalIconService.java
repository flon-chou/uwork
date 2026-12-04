package com.uwork.server.catalog.service;

import cn.hutool.core.util.StrUtil;
import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.model.CapabilityDO;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * 第三方条目图标登记服务（§3.17 2026-12-04 D1；V16 映射表）：
 * 目录搜索逐条下载上游图标→注册本地资产（复用 {@link CapabilityIconService} 类型/尺寸/SVG 校验）
 * →记 {@code business_capability_external_icon}；同 source+external_id 已有键复用，导入/刷新同源读取。
 * 取图失败、上游无图、地址非法、注册校验拒绝与批量超时一律收敛为 null（不阻断搜索）；
 * 远程地址只在本服务内部消费，绝不进入 API 响应。
 */
@Service
public class ExternalIconService {

    private static final Logger LOG = LoggerFactory.getLogger(ExternalIconService.class);

    /** 批内并发度：搜索单页≤30 条，6 路并行下载压缩等待。 */
    private static final int MAX_PARALLEL = 6;
    /** 批量解析总时限（秒）：超时条目按无图标返回，后台完成后再写入映射供下次复用。 */
    private static final long SEARCH_TIMEOUT_SECONDS = 8;
    /** 排队上限：超出即丢弃本次任务（条目回退类型默认），避免搜索请求堆积。 */
    private static final int MAX_QUEUED = 256;

    private final CapabilityRepository capabilities;
    private final CapabilityIconService icons;
    private final SourceHttpClient sourceHttp;
    private final ThreadPoolExecutor pool;

    public ExternalIconService(
            CapabilityRepository capabilities,
            CapabilityIconService icons,
            SourceHttpClient sourceHttp) {
        this.capabilities = capabilities;
        this.icons = icons;
        this.sourceHttp = sourceHttp;
        this.pool = new ThreadPoolExecutor(
                MAX_PARALLEL, MAX_PARALLEL, 60, TimeUnit.SECONDS,
                new LinkedBlockingQueue<>(MAX_QUEUED),
                runnable -> {
                    Thread thread = new Thread(runnable, "capability-icon-resolve");
                    thread.setDaemon(true);
                    return thread;
                },
                new ThreadPoolExecutor.DiscardPolicy());
    }

    /** 搜索条目图标候选（externalId＋上游地址；地址可空）。 */
    public record IconCandidate(String externalId, String iconUrl) {}

    /** 关闭解析线程池（Spring 上下文销毁；线程为守护线程，未完成任务由调用方超时兜底）。 */
    @PreDestroy
    void shutdown() {
        pool.shutdownNow();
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
            // D-1：同步取图失败必须可观测（含来源/条目/原因），调用方仍按图标可选降级
            LOG.warn("同步图标登记失败：source={}, externalId={}, 原因={}",
                    sourceType, externalId, e.getMessage());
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
                    sourceType, externalId, e.getMessage());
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

    /**
     * 搜索批量解析：命中登记直接复用；未命中且地址合法（http/https）时下载→注册→登记。
     * 单项异常与整体超时均不抛出；返回 externalId→icon_key（未解析项不出现）。
     */
    public Map<String, String> resolveForSearch(String sourceType, List<IconCandidate> candidates) {
        Map<String, String> resolved = new ConcurrentHashMap<>();
        if (candidates == null || candidates.isEmpty()) {
            return resolved;
        }
        List<CompletableFuture<?>> futures = new ArrayList<>(candidates.size());
        for (IconCandidate candidate : candidates) {
            if (candidate == null || StrUtil.isBlank(candidate.externalId())) {
                continue;
            }
            try {
                futures.add(CompletableFuture.runAsync(() -> {
                    String iconKey = resolveOne(sourceType, candidate);
                    if (StrUtil.isNotBlank(iconKey)) {
                        resolved.put(candidate.externalId(), iconKey);
                    }
                }, pool));
            } catch (RuntimeException e) {
                // 队列已满：本项回退类型默认，但必须可观测（D-1）
                LOG.warn("搜索图标任务队列已满，本项回退类型默认：source={}, externalId={}",
                        sourceType, candidate.externalId());
            }
        }
        if (futures.isEmpty()) {
            return resolved;
        }
        try {
            CompletableFuture.allOf(futures.toArray(CompletableFuture[]::new))
                    .get(SEARCH_TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } catch (Exception e) {
            LOG.warn("搜索图标批量解析超过 {}s，未完成项回退类型默认：source={}, 待完成 {} 项, 原因={}",
                    SEARCH_TIMEOUT_SECONDS, sourceType,
                    candidates.size() - resolved.size(), e.toString());
        }
        return resolved;
    }

    /** 单项解析（永不抛出）：登记命中→复用；否则校验地址→下载→注册→登记。 */
    private String resolveOne(String sourceType, IconCandidate candidate) {
        try {
            Optional<String> cached = findRegistered(sourceType, candidate.externalId());
            if (cached.isPresent()) {
                return cached.get();
            }
            String iconUrl = candidate.iconUrl();
            if (StrUtil.isBlank(iconUrl) || !CapabilitySyncService.isHttpUrl(iconUrl)) {
                return null;
            }
            byte[] bytes = sourceHttp.getBytes(iconUrl);
            return registerImported(sourceType, candidate.externalId(), bytes);
        } catch (RuntimeException e) {
            LOG.warn("搜索图标解析失败（回退类型默认）：source={}, externalId={}, 原因={}",
                    sourceType, candidate.externalId(), e.getMessage());
            return null;
        }
    }
}