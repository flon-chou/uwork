package com.uwork.server.catalog.service;

import cn.hutool.cache.CacheUtil;
import cn.hutool.cache.impl.TimedCache;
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
 * 第三方条目图标服务（§3.17 2026-12-05 裁定；V16 映射表）：
 * 目录搜索预热逐条下载上游图标→校验/规范化→**只写短 TTL 内存缓存**（不注册、不落盘），
 * 浏览展示经代理端点读缓存；导入/同步才注册本地资产（复用 {@link CapabilityIconService} 校验）
 * 并记 {@code business_capability_external_icon}，同 source+external_id 已有键复用。
 * 取图失败、上游无图、地址非法、校验拒绝与批量超时一律收敛为无图（不阻断搜索）；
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
    /** 浏览预热缓存 TTL（毫秒）：覆盖单次目录浏览会话，过期回退类型默认。 */
    private static final long BROWSE_CACHE_TTL_MILLIS = 30 * 60 * 1000L;
    /** 浏览预热缓存条数上限：超上限先 prune 过期项、仍超则跳过写入（内存界）。 */
    private static final int MAX_CACHED = 256;

    /** 浏览预热缓存值（字节＋Content-Type，代理端点直回）。 */
    public record CachedIcon(byte[] bytes, String contentType) {}

    private final TimedCache<String, CachedIcon> browseCache =
            CacheUtil.newTimedCache(BROWSE_CACHE_TTL_MILLIS);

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
     * 搜索批量解析：命中登记直接复用回 icon_key；未命中且地址合法（http/https）时
     * 下载→规范化→只写浏览预热缓存（不注册，2026-12-05 裁定）。
     * 单项异常与整体超时均不抛出；返回 externalId→icon_key（仅已登记项出现）。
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

    /** 单项解析（永不抛出）：登记命中→复用；否则校验地址→下载→规范化→预热缓存。 */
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
            putBrowseCache(sourceType, candidate.externalId(), icons.normalizeSynced(bytes));
            return null;
        } catch (RuntimeException e) {
            LOG.warn("搜索图标解析失败（回退类型默认）：source={}, externalId={}, 原因={}",
                    sourceType, candidate.externalId(), e.getMessage());
            return null;
        }
    }

    /** 浏览代理读（2026-12-05 裁定）：命中搜索预热缓存即回；未命中空（控制器 404 前端回退）。 */
    public Optional<CachedIcon> browseIcon(String sourceType, String externalId) {
        if (StrUtil.isBlank(sourceType) || StrUtil.isBlank(externalId)) {
            return Optional.empty();
        }
        return Optional.ofNullable(browseCache.get(sourceType + "|" + externalId));
    }

    private void putBrowseCache(String sourceType, String externalId, byte[] bytes) {
        if (browseCache.size() >= MAX_CACHED) {
            browseCache.prune();
            if (browseCache.size() >= MAX_CACHED) {
                return;
            }
        }
        browseCache.put(sourceType + "|" + externalId,
                new CachedIcon(bytes, icons.contentTypeOf(bytes)));
    }
}