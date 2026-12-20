package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.adapter.service.ChannelJson;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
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
import java.util.Set;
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
    private final long bodyReadTimeoutMs;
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
            @Value("${uwork.channel-model-sync.body-read-timeout-ms:30000}") long bodyReadTimeoutMs) {
        if (bodyReadTimeoutMs <= 0) {
            throw new IllegalArgumentException("模型列表正文读取超时必须为正数");
        }
        this.admin = admin;
        this.audit = audit;
        this.mapper = mapper;
        this.http = http;
        this.bodyReadTimeoutMs = bodyReadTimeoutMs;
        bodyDeadlineScheduler.setRemoveOnCancelPolicy(true);
        bodyDeadlineScheduler.setKeepAliveTime(1, TimeUnit.SECONDS);
        bodyDeadlineScheduler.allowCoreThreadTimeOut(true);
    }

    /** 仅对已核证的 OpenAI 兼容协议请求 /models；任何失败都不改写渠道目录或启用状态。 */
    public SyncResult syncModels(String channelId) {
        long start = System.nanoTime();
        final ChannelDO channel;
        try {
            channel = admin.find(channelId);
        } catch (RuntimeException e) {
            recordSyncFailure(channelId, -1, start);
            throw e;
        }

        final ChannelRuntimeConfig config;
        try {
            config = admin.runtimeConfig(channel);
        } catch (RuntimeException e) {
            throw recordSyncFailure(channelId, -1, start,
                    upstreamError("上游模型列表请求失败，请检查渠道连接或手动添加模型", -1));
        }
        final List<CatalogEntry> catalog;
        try {
            requireOpenAIProtocol(config);
            catalog = readCatalogStrict(channel.modelCatalogJson());
        } catch (RuntimeException e) {
            recordSyncFailure(channelId, -1, start);
            throw e;
        }

        int httpStatus = -1;
        final List<ModelCandidate> candidates;
        try {
            // 解密、URL/密钥校验与请求头构造都必须处于统一失败边界内，避免存储值进入异常响应。
            String apiKey = admin.decryptKey(channel);
            var request = ChannelUpstreamRequest.modelsRequest(config.baseUrl(), apiKey);
            try (SafeUpstreamHttp.Handle response = http.send(
                    request, Duration.ofMillis(config.timeoutMs()))) {
                httpStatus = response.code();
                try (InputStream body = response.body() == null
                        ? InputStream.nullInputStream()
                        : response.body().byteStream()) {
                    if (httpStatus < 200 || httpStatus >= 300) {
                        throw upstreamError("上游模型列表返回 HTTP " + httpStatus, httpStatus);
                    }
                    String boundedBody = readBoundedBody(body, response::close);
                    candidates = parseCandidates(boundedBody, catalog, httpStatus);
                }
            }
        } catch (ApiException e) {
            ApiException failure = ApiError.GATEWAY_CHANNEL_UNAVAILABLE.equals(e.code())
                    ? e
                    : upstreamError("上游模型列表请求失败，请检查渠道连接或手动添加模型", -1);
            throw recordSyncFailure(channelId, statusOf(failure), start, failure);
        } catch (Exception e) {
            throw recordSyncFailure(channelId, httpStatus, start,
                    upstreamError("上游模型列表请求失败，请检查渠道连接或手动添加模型", httpStatus));
        }

        long latencyMs = elapsedMs(start);
        audit.write(
                SYNC_ACTION,
                "model_channel",
                channel.id(),
                null,
                Map.of(
                        "ok", true,
                        "http_status", httpStatus,
                        "candidate_count", candidates.size(),
                        "latency_ms", latencyMs));
        return new SyncResult(channel.id(), Instant.now(), candidates);
    }

    /**
     * 行锁串行化读改写。平台模型 ID 由服务端按「供应商标识/上游模型 ID」生成（ADR-028），
     * 幂等身份因此是上游模型 ID：同一上游 ID 重复添加即跳过，改过上游 ID 的条目同样算已添加。
     */
    @Transactional
    public BatchResult addModels(String channelId, List<ModelAddRequest> requested) {
        ChannelDO channel = admin.findForUpdate(channelId);
        List<CatalogEntry> catalog = readCatalogStrict(channel.modelCatalogJson());
        List<CatalogEntry> merged = new ArrayList<>(catalog);
        int added = 0;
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
            CatalogEntry entry = CatalogEntry.forUpstream(channel.provider(), upstreamModelId, model.capabilities());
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
            added++;
        }
        if (added > 0) {
            List<CatalogEntry> saved = List.copyOf(merged);
            admin.replaceModelCatalog(channel.id(), saved);
            audit.write(
                    "admin.channel.models.added",
                    "model_channel",
                    channel.id(),
                    catalogSnapshot(catalog),
                    Map.of(
                            "model_count", saved.size(),
                            "model_ids", modelIds(saved),
                            "added", added,
                            "skipped", skipped));
        }
        return new BatchResult(channel.id(), added, skipped);
    }

    /** 按需替换上游模型标识与能力标注；平台模型 ID 由 model_id 查询参数寻址且不可修改。 */
    @Transactional
    public void updateModel(
            String channelId, String modelId, String upstreamModelId, List<String> capabilities) {
        requireModelId(modelId);
        if (upstreamModelId == null && capabilities == null) {
            throw new IllegalArgumentException("至少提供 upstream_model_id 或 capabilities");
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
                        "after_capabilities", replacement.capabilities()));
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

    private List<ModelCandidate> parseCandidates(
            String body, List<CatalogEntry> catalog, int httpStatus) {
        final JsonNode root;
        try {
            root = mapper.readTree(body);
        } catch (Exception e) {
            throw upstreamError("上游模型列表响应格式无效", httpStatus);
        }
        if (root == null || !root.isObject() || !root.path("data").isArray()) {
            throw upstreamError("上游模型列表响应格式无效", httpStatus);
        }
        JsonNode data = root.path("data");
        if (data.isEmpty()) {
            throw upstreamError("上游模型列表为空", httpStatus);
        }
        if (data.size() > MAX_CANDIDATES) {
            throw upstreamError("上游模型列表候选数量超过上限", httpStatus);
        }
        Set<String> seen = new LinkedHashSet<>();
        List<ModelCandidate> candidates = new ArrayList<>();
        for (JsonNode model : data) {
            if (!model.isObject()) {
                throw upstreamError("上游模型列表响应格式无效", httpStatus);
            }
            JsonNode id = model.path("id");
            if (!id.isTextual() || id.asText().isBlank() || id.asText().length() > MAX_MODEL_ID_LENGTH) {
                throw upstreamError("上游模型列表响应格式无效", httpStatus);
            }
            String normalized = id.asText().strip();
            if (!seen.add(normalized)) {
                continue;
            }
            // 平台模型 ID 由上游模型 ID 派生且添加后只读：目录里有同一上游 ID 的条目即为「已添加」，
            // 候选与目录条目一一对应，不存在一个上游映射多个平台模型的关联关系
            boolean alreadyAdded = catalog.stream()
                    .anyMatch(entry -> normalized.equals(entry.upstreamModelId()));
            candidates.add(new ModelCandidate(normalized, alreadyAdded));
        }
        return List.copyOf(candidates);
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

    public record BatchResult(String channel_id, int added, int skipped) {}

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record RemoveResult(
            String channel_id,
            String model_id,
            int remaining_models,
            boolean routing_enabled,
            String warning) {}
}
