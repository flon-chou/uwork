package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.adapter.service.ChannelJson;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.relay.manager.SafeUpstreamHttp;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import com.uwork.server.modelgateway.relay.model.Protocol;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.adapter.dto.ModelAddRequest;
import com.uwork.server.modelgateway.adapter.dto.ModelCandidate;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 渠道模型同步与目录变更：同步只读上游，批量添加幂等，移除显式提示路由影响并落 operator 审计。
 * 平台模型 ID 由服务端生成（「供应商标识/上游模型 ID」），添加请求不受理 model_id。
 * 模型列表正文从收到响应头起受独立总截止时间约束，到期关闭流；调度线程空闲后自动回收。
 */
@Service
public class ChannelModelSyncService {

    private static final int MAX_RESPONSE_BYTES = 1024 * 1024;
    private static final int MAX_CANDIDATES = 1000;
    private static final int MAX_MODEL_ID_LENGTH = 512;
    private static final String SYNC_ACTION = "admin.channel.models.sync";
    private static final String SYNC_FAILED_ACTION = "admin.channel.models.sync_failed";

    private final ChannelAdminService admin;
    private final AuditPort audit;
    private final ObjectMapper mapper;
    private final SafeUpstreamHttp http;
    private final ModelSyncSnapshotService snapshots;
    private final com.uwork.server.modelgateway.adapter.service.ChannelAdapterService adapters;
    private final OverlayRepository overlays;
    private final PriceModelRepository priceModels;
    private final UpstreamPriceSyncService priceSync;
    private final long bodyReadTimeoutMs;
    private final Map<String, CachedCandidates> candidateCache = new ConcurrentHashMap<>();
    private final AtomicLong activeBodyDeadlines = new AtomicLong();
    private final ScheduledThreadPoolExecutor bodyDeadlineScheduler = new ScheduledThreadPoolExecutor(
            1, task -> {
                Thread thread = new Thread(task, "channel-model-body-deadline");
                thread.setDaemon(true);
                return thread;
            });

    public ChannelModelSyncService(
            ChannelAdminService admin,
            AuditPort audit,
            ObjectMapper mapper,
            SafeUpstreamHttp http,
            ModelSyncSnapshotService snapshots,
            com.uwork.server.modelgateway.adapter.service.ChannelAdapterService adapters,
            OverlayRepository overlays,
            PriceModelRepository priceModels,
            UpstreamPriceSyncService priceSync,
            @Value("${uwork.channel-model-sync.body-read-timeout-ms:30000}") long bodyReadTimeoutMs) {
        if (bodyReadTimeoutMs <= 0) {
            throw new IllegalArgumentException("模型列表正文读取超时必须为正数");
        }
        this.admin = admin;
        this.audit = audit;
        this.mapper = mapper;
        this.http = http;
        this.snapshots = snapshots;
        this.adapters = adapters;
        this.overlays = overlays;
        this.priceModels = priceModels;
        this.priceSync = priceSync;
        this.bodyReadTimeoutMs = bodyReadTimeoutMs;
        bodyDeadlineScheduler.setRemoveOnCancelPolicy(true);
        bodyDeadlineScheduler.setKeepAliveTime(1, TimeUnit.SECONDS);
        bodyDeadlineScheduler.allowCoreThreadTimeOut(true);
    }

    public SyncResult syncModels(String channelId) {
        long start = System.nanoTime();
        final ChannelDO channel;
        try {
            channel = admin.find(channelId);
        } catch (RuntimeException e) {
            recordSyncFailure(channelId, -1, start);
            throw e;
        }
        List<CatalogEntry> catalog;
        try {
            catalog = readCatalogStrict(channel.modelCatalogJson());
        } catch (RuntimeException e) {
            recordSyncFailure(channelId, -1, start);
            throw e;
        }
        List<ModelCandidate> candidates = fetchSnapshots(channel, true).stream().map(model -> {
            String id = model.path("upstream_model_id").asText();
            return new ModelCandidate(id, catalog.stream().anyMatch(e -> id.equals(e.upstreamModelId())),
                    model.path("capabilities_norm"), model.path("context_window"), model.path("max_output_tokens"));
        }).toList();
        Instant syncedAt = Instant.now();
        candidateCache.put(channelId, new CachedCandidates(fingerprint(channel), syncedAt, candidates));
        return new SyncResult(channelId, syncedAt, candidates);
    }

    /** 最近一次成功同步的候选（内存缓存，按渠道连接指纹校验；连接变更后失效，首次或重启后为空）。 */
    public CandidatesResult cachedCandidates(String channelId) {
        ChannelDO channel = admin.find(channelId);
        CachedCandidates cached = candidateCache.get(channelId);
        if (cached == null || !cached.fingerprint().equals(fingerprint(channel))) {
            return new CandidatesResult(channelId, null, List.of());
        }
        return new CandidatesResult(channelId, cached.syncedAt(), cached.candidates());
    }

    private static String fingerprint(ChannelDO channel) {
        return channel.provider() + "\n" + channel.customBaseUrl() + "\n" + channel.customProtocol()
                + "\n" + keyDigest(channel);
    }

    private static String keyDigest(ChannelDO channel) {
        byte[] cipher = channel.apiKeyCipher();
        return cn.hutool.crypto.digest.DigestUtil.sha256Hex(cipher == null ? new byte[0] : cipher);
    }

    private List<tools.jackson.databind.node.ObjectNode> fetchSnapshots(ChannelDO channel, boolean auditSync) {
        long start = System.nanoTime();
        int httpStatus = -1;
        final ChannelRuntimeConfig config;
        try {
            config = admin.runtimeConfig(channel);
        } catch (RuntimeException e) {
            ApiException failure = upstreamError("上游模型列表请求失败，请检查渠道连接或手动添加模型", -1);
            if (auditSync) recordSyncFailure(channel.id(), -1, start);
            throw failure;
        }
        try {
            requireOpenAIProtocol(config);
        } catch (ApiException e) {
            if (auditSync) recordSyncFailure(channel.id(), -1, start);
            throw e;
        } catch (RuntimeException e) {
            if (auditSync) recordSyncFailure(channel.id(), -1, start);
            throw upstreamError("上游模型列表请求失败，请检查渠道连接或手动添加模型", -1);
        }
        try {
            String provider = channel.provider();
            String endpoint = channel.customBaseUrl() == null ? adapters.find(provider)
                    .map(com.uwork.server.modelgateway.adapter.model.ChannelAdapterDefinition::nativeModelsUrl)
                    .orElse(null) : null;
            boolean paged = endpoint != null && "dashscope".equals(provider);
            String apiKey = admin.decryptKey(channel);
            ChannelUpstreamRequest.validateApiKey(apiKey);
            List<tools.jackson.databind.node.ObjectNode> result = new ArrayList<>();
            Set<String> seen = new LinkedHashSet<>();
            int consumed = 0;
            for (int page = 1; ; page++) {
                okhttp3.Request request;
                if (endpoint == null) {
                    request = ChannelUpstreamRequest.modelsRequest(config.baseUrl(), apiKey);
                } else {
                    okhttp3.HttpUrl.Builder url = okhttp3.HttpUrl.get(endpoint).newBuilder();
                    if (paged) url.addQueryParameter("page_no", Integer.toString(page)).addQueryParameter("page_size", "100");
                    request = new okhttp3.Request.Builder().url(url.build()).header("Authorization", "Bearer " + apiKey).get().build();
                }
                JsonNode root;
                try (SafeUpstreamHttp.Handle response = http.send(request, Duration.ofMillis(config.timeoutMs()))) {
                    httpStatus = response.code();
                    if (httpStatus < 200 || httpStatus >= 300) throw upstreamError("上游模型列表返回 HTTP " + httpStatus, httpStatus);
                    try (InputStream body = response.body() == null ? InputStream.nullInputStream() : response.body().byteStream()) {
                        root = mapper.readTree(readBoundedBody(body, response::close));
                    }
                }
                if (root == null || !root.isObject() || root.path("success").isBoolean() && !root.path("success").asBoolean()) {
                    throw upstreamError("上游模型列表响应格式无效", httpStatus);
                }
                JsonNode data = paged ? root.path("output").path("models") : root.path("data");
                if (!data.isArray() || data.isEmpty()) throw upstreamError("上游模型列表为空或响应格式无效", httpStatus);
                consumed += data.size();
                if (consumed > MAX_CANDIDATES) throw upstreamError("上游模型列表候选数量超过上限", httpStatus);
                int previousSize = result.size();
                for (JsonNode model : data) {
                    final tools.jackson.databind.node.ObjectNode value;
                    try {
                        // 只有登记的原生端点才按供应商原生格式解析；兼容端点（含自定义地址）只取 ID
                        value = endpoint != null ? NativeModelCatalogService.parse(mapper, provider, model)
                                : NativeModelCatalogService.compatible(mapper, model);
                    } catch (ApiException e) {
                        throw upstreamError(e.getMessage(), httpStatus);
                    }
                    if (seen.add(value.path("upstream_model_id").asText())) result.add(value);
                }
                if (!paged) break;
                JsonNode total = root.path("output").path("total");
                if (!total.isIntegralNumber() || total.asLong() < consumed || total.asLong() > MAX_CANDIDATES) {
                    throw upstreamError("上游模型列表分页信息无效", httpStatus);
                }
                if (consumed >= total.asLong()) break;
                if (result.size() == previousSize) throw upstreamError("上游模型列表分页未推进", httpStatus);
            }
            if (auditSync) audit.write(SYNC_ACTION, "model_channel", channel.id(), null,
                    Map.of("ok", true, "http_status", httpStatus, "candidate_count", result.size(), "latency_ms", elapsedMs(start)));
            return result;
        } catch (ApiException e) {
            ApiException failure = e.extraProperties().containsKey("http_status")
                    ? e : upstreamError("上游模型列表请求失败，请检查渠道连接或手动添加模型", -1);
            if (auditSync) recordSyncFailure(channel.id(), statusOf(failure), start);
            throw failure;
        } catch (Exception e) {
            ApiException failure = upstreamError("上游模型列表请求失败，请检查渠道连接或手动添加模型", httpStatus);
            if (auditSync) recordSyncFailure(channel.id(), httpStatus, start);
            throw failure;
        }
    }

    /**
     * 拉取上游快照（不持锁、不开事务）：上游请求可能翻页且单页超时较长，不能在渠道行锁与数据库事务内发起。
     * 指定模型须先在目录中存在，目录为空或模型不存在时不请求上游。调用方随后把结果交给持锁的写入方法。
     */
    public UpstreamFetch fetchForResync(String channelId, String modelId) {
        ChannelDO channel = admin.find(channelId);
        resyncTargets(readCatalogStrict(channel.modelCatalogJson()), modelId);
        return UpstreamFetch.of(channel, fetchSnapshots(channel, true));
    }

    /**
     * 添加前预取上游快照（不持锁）。批次先按与写入相同的规则校验，非法批次不请求上游；
     * 取不到快照时结果为「未取得」，由写入方提示，不阻断添加。
     */
    public UpstreamFetch prefetchForAdd(String channelId, List<ModelAddRequest> requested) {
        ChannelDO channel = admin.find(channelId);
        AdditionPlan plan = planAdditions(channel.provider(), readCatalogStrict(channel.modelCatalogJson()), requested);
        if (plan.additions().isEmpty()) {
            return UpstreamFetch.of(channel, List.of());
        }
        try {
            return UpstreamFetch.of(channel, fetchSnapshots(channel, false));
        } catch (ApiException e) {
            return UpstreamFetch.of(channel, null);
        }
    }

    @Transactional
    public ResyncResult resync(String channelId, String modelId, UpstreamFetch fetched, String actor) {
        ChannelDO channel = admin.findForUpdate(channelId);
        requireSameSource(fetched, channel);
        List<CatalogEntry> entries = resyncTargets(readCatalogStrict(channel.modelCatalogJson()), modelId);
        List<tools.jackson.databind.node.ObjectNode> diffs = new ArrayList<>();
        List<MissingModel> missing = new ArrayList<>();
        for (CatalogEntry entry : entries) {
            var candidate = fetched.values().stream()
                    .filter(v -> entry.upstreamModelId().equals(v.path("upstream_model_id").asText()))
                    .findFirst().orElse(null);
            if (candidate != null) {
                snapshots.createDiff(entry, candidate, actor).ifPresent(diffs::add);
            } else if (modelId != null) {
                throw upstreamError("上游列表未返回模型：" + entry.upstreamModelId(), 200);
            } else {
                // 整渠道重新同步：未返回的模型单列，不生成差异、不改快照与运营值
                missing.add(new MissingModel(entry.modelId(), entry.upstreamModelId()));
            }
        }
        return new ResyncResult(diffs, missing);
    }

    private static List<CatalogEntry> resyncTargets(List<CatalogEntry> catalog, String modelId) {
        List<CatalogEntry> entries = catalog.stream()
                .filter(e -> modelId == null || modelId.equals(e.modelId())).toList();
        if (entries.isEmpty()) throw new ApiException(ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND, "渠道模型不存在");
        return entries;
    }

    /**
     * 行锁串行化读改写。平台模型 ID 由服务端按「供应商标识/上游模型 ID」生成（ADR-028），
     * 幂等身份因此是上游模型 ID：同一上游 ID 重复添加即跳过，改过上游 ID 的条目同样算已添加。
     */
    @Transactional
    public BatchResult addModels(String channelId, List<ModelAddRequest> requested, UpstreamFetch prefetched) {
        ChannelDO channel = admin.findForUpdate(channelId);
        List<CatalogEntry> catalog = readCatalogStrict(channel.modelCatalogJson());
        AdditionPlan plan = planAdditions(channel.provider(), catalog, requested);
        int added = plan.additions().size();
        String snapshotWarning = null;
        if (added > 0) {
            requireSameSource(prefetched, channel);
            List<tools.jackson.databind.node.ObjectNode> fetched =
                    prefetched.values() == null ? List.of() : prefetched.values();
            if (prefetched.values() == null) {
                snapshotWarning = "模型已添加，上游快照未取得，请重新同步或由运营补齐";
            }
            for (CatalogEntry entry : plan.additions()) {
                var candidate = fetched.stream()
                        .filter(v -> entry.upstreamModelId().equals(v.path("upstream_model_id").asText()))
                        .findFirst().orElse(null);
                snapshots.add(entry.modelId(), entry.upstreamModelId(), candidate);
                if (candidate == null) snapshotWarning = "模型已添加，部分上游快照未取得，请重新同步或由运营补齐";
                else if (!priceSync.publishFromSnapshot(entry.modelId(), candidate.path("prices_raw"))
                        && snapshotWarning == null) {
                    snapshotWarning = "模型已添加，上游原价未能自动同步，请到模型配置补齐或重新同步";
                }
            }
            List<CatalogEntry> saved = new ArrayList<>(catalog);
            saved.addAll(plan.additions());
            admin.replaceModelCatalog(channel.id(), List.copyOf(saved));
            markCachedCandidatesAdded(channel, requested);
            audit.write(
                    "admin.channel.models.added",
                    "model_channel",
                    channel.id(),
                    catalogSnapshot(catalog),
                    Map.of(
                            "model_count", saved.size(),
                            "model_ids", modelIds(saved),
                            "added", added,
                            "skipped", plan.skipped()));
        }
        return new BatchResult(channel.id(), added, plan.skipped(), snapshotWarning);
    }

    /**
     * 批次纯校验与新增计划：预取前与持锁写入时共用同一规则，保证非法批次不请求上游、
     * 持锁后仍以当时目录为准。同一上游 ID（含目录内与批次内重复）跳过；生成的平台 ID 被占用即拒绝。
     */
    static AdditionPlan planAdditions(String provider, List<CatalogEntry> catalog, List<ModelAddRequest> requested) {
        List<CatalogEntry> merged = new ArrayList<>(catalog);
        List<CatalogEntry> additions = new ArrayList<>();
        int skipped = 0;
        for (ModelAddRequest model : requested) {
            if (model == null) {
                throw new IllegalArgumentException("models 元素必须是非空对象");
            }
            String upstreamModelId = requireUpstreamModelId(model.upstream_model_id());
            if (merged.stream().anyMatch(existing -> existing.upstreamModelId().equals(upstreamModelId))) {
                skipped++;
                continue;
            }
            CatalogEntry entry = CatalogEntry.forUpstream(provider, upstreamModelId, model.capabilities());
            // 平台模型 ID 创建后只读：改过上游 ID 的条目仍占着原 ID，不能被新条目顶替或合并
            CatalogEntry occupied = merged.stream()
                    .filter(existing -> existing.modelId().equals(entry.modelId()))
                    .findFirst()
                    .orElse(null);
            if (occupied != null) {
                throw new IllegalArgumentException("平台模型 ID 已被渠道内另一模型占用：" + entry.modelId()
                        + "（上游模型 ID " + occupied.upstreamModelId() + "），请先移除该模型");
            }
            merged.add(entry);
            additions.add(entry);
        }
        return new AdditionPlan(List.copyOf(additions), skipped);
    }

    private void markCachedCandidatesAdded(ChannelDO channel, List<ModelAddRequest> requested) {
        CachedCandidates cached = candidateCache.get(channel.id());
        if (cached == null || !cached.fingerprint().equals(fingerprint(channel))) {
            return;
        }
        java.util.Set<String> requestedIds = new java.util.HashSet<>();
        for (ModelAddRequest model : requested) {
            if (model != null && model.upstream_model_id() != null) {
                requestedIds.add(model.upstream_model_id().trim());
            }
        }
        List<ModelCandidate> updated = cached.candidates().stream()
                .map(candidate -> requestedIds.contains(candidate.upstreamModelId())
                        ? new ModelCandidate(candidate.upstreamModelId(), true, candidate.capabilities(),
                                candidate.context_window(), candidate.max_output_tokens())
                        : candidate)
                .toList();
        candidateCache.put(channel.id(), new CachedCandidates(cached.fingerprint(), cached.syncedAt(), updated));
    }

    record AdditionPlan(List<CatalogEntry> additions, int skipped) {}

    /** 预取期间渠道连接被修改时，旧连接拉到的结果不得写入快照或差异。 */
    private static void requireSameSource(UpstreamFetch fetched, ChannelDO latest) {
        if (!fetched.sameSource(latest)) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                    "渠道连接在同步期间已修改，请重新同步");
        }
    }

    /** 按需替换上游模型标识与能力标注；平台模型 ID 由 model_id 查询参数寻址且不可修改。 */
    @Transactional
    public void updateModel(
            String channelId, String modelId, String upstreamModelId, List<String> capabilities, JsonNode windows) {
        requireModelId(modelId);
        if (upstreamModelId == null && capabilities == null && windows.isEmpty()) {
            throw new IllegalArgumentException("至少提供 upstream_model_id、capabilities 或快照覆盖字段");
        }
        String nextUpstream = upstreamModelId == null ? null : requireUpstreamModelId(upstreamModelId);
        ChannelDO channel = admin.findForUpdate(channelId);
        List<CatalogEntry> catalog = readCatalogStrict(channel.modelCatalogJson());
        CatalogEntry before = catalog.stream()
                .filter(entry -> entry.modelId().equals(modelId))
                .findFirst()
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND, "渠道模型不存在：" + modelId));
        CatalogEntry replacement = new CatalogEntry(
                modelId,
                nextUpstream == null ? before.upstreamModelId() : nextUpstream,
                capabilities == null ? before.capabilities() : capabilities);
        List<CatalogEntry> updated = catalog.stream()
                .map(entry -> entry.modelId().equals(modelId) ? replacement : entry)
                .toList();
        admin.replaceModelCatalog(channel.id(), updated);
        if (!windows.isEmpty()) snapshots.patchWindows(modelId, channel.provider(), replacement.upstreamModelId(), windows);
        audit.write(
                "admin.channel.models.updated",
                "model_channel",
                channel.id(),
                catalogSnapshot(catalog),
                Map.of(
                        "model_count", updated.size(),
                        "model_ids", modelIds(updated),
                        "model_id", modelId,
                        "before_upstream_model_id", before.upstreamModelId(),
                        "after_upstream_model_id", replacement.upstreamModelId(),
                        "before_capabilities", before.capabilities(),
                        "after_capabilities", replacement.capabilities(),
                        "snapshot_override_fields", windows.propertyNames()));
    }

    /** 移除平台模型映射；空目录明确不再参与路由，审计只记录模型标识与数量，不记录密钥。 */
    @Transactional
    public RemoveResult removeModel(String channelId, String modelId) {
        requireModelId(modelId);
        ChannelDO channel = admin.findForUpdate(channelId);
        List<CatalogEntry> catalog = readCatalogStrict(channel.modelCatalogJson());
        CatalogEntry removed = catalog.stream()
                .filter(entry -> entry.modelId().equals(modelId))
                .findFirst()
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND, "渠道模型不存在：" + modelId));
        List<CatalogEntry> remaining = catalog.stream()
                .filter(entry -> !entry.modelId().equals(modelId))
                .toList();
        admin.replaceModelCatalog(channel.id(), remaining);
        snapshots.remove(modelId);
        // 平台模型只属于唯一渠道：移除即移除该模型的业务配置，避免残留覆盖层/价格在列表里成为 0 渠道幽灵行
        overlays.delete(modelId);
        priceModels.deleteModelPrices(modelId);
        boolean routingEnabled = !remaining.isEmpty() && "active".equals(channel.status());
        String warning = remaining.isEmpty() ? "该渠道已无模型，将不再参与路由" : null;
        audit.write(
                "admin.channel.models.removed",
                "model_channel",
                channel.id(),
                catalogSnapshot(catalog),
                Map.of(
                        "model_count", remaining.size(),
                        "model_ids", modelIds(remaining),
                        "removed_model_id", removed.modelId(),
                        "removed_upstream_model_id", removed.upstreamModelId(),
                        "routing_enabled", routingEnabled));
        return new RemoveResult(channel.id(), modelId, remaining.size(), routingEnabled, warning);
    }

    /** model_id 经查询参数寻址：缺失或空白在触达目录前即拒绝，不落到「模型不存在」的 404。 */
    private static void requireModelId(String modelId) {
        if (modelId == null || modelId.isBlank()) {
            throw new IllegalArgumentException("model_id 必须是非空字符串");
        }
    }

    /** 添加与编辑同一口径：上游模型 ID 去首尾空白后必须非空（它是平台模型 ID 的组成部分）。 */
    private static String requireUpstreamModelId(String upstreamModelId) {
        if (upstreamModelId == null || upstreamModelId.isBlank()) {
            throw new IllegalArgumentException("upstream_model_id 必须为非空字符串");
        }
        return upstreamModelId.trim();
    }

    private void requireOpenAIProtocol(ChannelRuntimeConfig config) {
        if (!Protocol.OPENAI.equals(config.protocol())) {
            throw unsupportedSync();
        }
    }

    private static ApiException unsupportedSync() {
        return new ApiException(
                ApiError.GATEWAY_PARAM_REJECTED,
                HttpStatus.BAD_REQUEST,
                "当前渠道协议不支持模型同步，请手动添加模型")
                .withProperty("manual_add_required", true);
    }

    private List<CatalogEntry> readCatalogStrict(String json) {
        try {
            JsonNode node = mapper.readTree(json);
            ChannelJson.validateModelCatalog(node);
            return ChannelJson.readCatalog(json, mapper);
        } catch (Exception e) {
            throw new IllegalArgumentException("渠道模型目录无效，请先修复后再操作");
        }
    }

    private static Map<String, Object> catalogSnapshot(List<CatalogEntry> catalog) {
        return Map.of("model_count", catalog.size(), "model_ids", modelIds(catalog));
    }

    private static List<String> modelIds(List<CatalogEntry> catalog) {
        return catalog.stream().map(CatalogEntry::modelId).toList();
    }

    /** 从收到响应头起对整个正文读取设总截止时间；到期关闭流以取消底层连接并唤醒阻塞读取。 */
    private String readBoundedBody(InputStream input, Runnable closeResponse) throws IOException {
        long deadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(bodyReadTimeoutMs);
        activeBodyDeadlines.incrementAndGet();
        AtomicBoolean accounted = new AtomicBoolean();
        Runnable releaseDeadline = () -> {
            if (accounted.compareAndSet(false, true)) {
                activeBodyDeadlines.decrementAndGet();
            }
        };
        ScheduledFuture<?> deadline;
        try {
            deadline = bodyDeadlineScheduler.schedule(() -> {
                closeResponse.run();
                try {
                    input.close();
                } catch (IOException ignored) {
                    // 关闭失败仍由读取线程的既有失败边界收敛为脱敏 502。
                } finally {
                    releaseDeadline.run();
                }
            }, bodyReadTimeoutMs, TimeUnit.MILLISECONDS);
        } catch (RuntimeException e) {
            releaseDeadline.run();
            throw e;
        }
        try {
            byte[] body = input.readNBytes(MAX_RESPONSE_BYTES + 1);
            if (System.nanoTime() >= deadlineNanos) {
                throw new BodyReadTimeoutException();
            }
            if (body.length > MAX_RESPONSE_BYTES) {
                throw new ResponseLimitException();
            }
            return new String(body, StandardCharsets.UTF_8);
        } finally {
            deadline.cancel(false);
            releaseDeadline.run();
        }
    }

    /** 活跃正文截止任务数（资源归零断言用）。 */
    public long activeBodyDeadlines() {
        return activeBodyDeadlines.get();
    }

    private void recordSyncFailure(String channelId, int httpStatus, long start) {
        audit.write(
                SYNC_FAILED_ACTION,
                "model_channel",
                channelId,
                null,
                Map.of(
                        "ok", false,
                        "http_status", httpStatus,
                        "latency_ms", elapsedMs(start)));
    }

    private ApiException recordSyncFailure(
            String channelId, int httpStatus, long start, ApiException failure) {
        recordSyncFailure(channelId, httpStatus, start);
        return failure;
    }

    private static int statusOf(ApiException failure) {
        Object status = failure.extraProperties().get("http_status");
        return status instanceof Integer value ? value : -1;
    }

    private static long elapsedMs(long start) {
        return (System.nanoTime() - start) / 1_000_000;
    }

    private static ApiException upstreamError(String detail, int httpStatus) {
        return new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE, detail)
                .withProperty("http_status", httpStatus);
    }

    private static final class ResponseLimitException extends IOException {
        private ResponseLimitException() {
            super("上游模型列表响应超过大小上限");
        }
    }

    private static final class BodyReadTimeoutException extends IOException {
        private BodyReadTimeoutException() {
            super("上游模型列表正文读取超过总截止时间");
        }
    }

    public record SyncResult(String channel_id, Instant synced_at, List<ModelCandidate> candidates) {}

    public record CandidatesResult(String channel_id, Instant synced_at, List<ModelCandidate> candidates) {}

    private record CachedCandidates(String fingerprint, Instant syncedAt, List<ModelCandidate> candidates) {}

    public record BatchResult(String channel_id, int added, int skipped, String snapshot_warning) {}

    public record MissingModel(String model_id, String upstream_model_id) {}

    public record ResyncResult(List<tools.jackson.databind.node.ObjectNode> diffs, List<MissingModel> missing_models) {}

    /**
     * 请求内的上游拉取结果，绑定拉取时影响连接的渠道状态（身份、供应商、自定义地址与协议、密钥密文摘要）。
     * 只在本次请求内存中持有：不序列化、不进日志与审计；{@code values == null} 表示未取得。
     */
    public static final class UpstreamFetch {
        private final String channelId;
        private final String provider;
        private final String customBaseUrl;
        private final String customProtocol;
        private final String keyDigest;
        private final List<tools.jackson.databind.node.ObjectNode> values;

        private UpstreamFetch(ChannelDO channel, List<tools.jackson.databind.node.ObjectNode> values) {
            this.channelId = channel.id();
            this.provider = channel.provider();
            this.customBaseUrl = channel.customBaseUrl();
            this.customProtocol = channel.customProtocol();
            this.keyDigest = keyDigest(channel);
            this.values = values == null ? null : List.copyOf(values);
        }

        public static UpstreamFetch of(ChannelDO channel, List<tools.jackson.databind.node.ObjectNode> values) {
            return new UpstreamFetch(channel, values);
        }

        public List<tools.jackson.databind.node.ObjectNode> values() {
            return values;
        }

        boolean sameSource(ChannelDO latest) {
            return java.util.Objects.equals(channelId, latest.id())
                    && java.util.Objects.equals(provider, latest.provider())
                    && java.util.Objects.equals(customBaseUrl, latest.customBaseUrl())
                    && java.util.Objects.equals(customProtocol, latest.customProtocol())
                    && keyDigest.equals(keyDigest(latest));
        }

        private static String keyDigest(ChannelDO channel) {
            return ChannelModelSyncService.keyDigest(channel);
        }

        @Override
        public String toString() {
            return "UpstreamFetch[channel=" + channelId + "]";
        }
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record RemoveResult(
            String channel_id,
            String model_id,
            int remaining_models,
            boolean routing_enabled,
            String warning) {}
}
