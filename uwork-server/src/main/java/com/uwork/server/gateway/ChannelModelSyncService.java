package com.uwork.server.gateway;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.uwork.server.admin.AdminAuditWriter;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.gateway.ChannelRepository.ChannelRow;
import com.uwork.server.gateway.dto.ModelCandidate;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 渠道模型同步与目录变更：同步只读上游，批量添加幂等，移除显式提示路由影响并落 operator 审计。 */
@Service
public class ChannelModelSyncService {

    private final ChannelAdminService admin;
    private final AdminAuditWriter audit;
    private final ObjectMapper mapper;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    public ChannelModelSyncService(
            ChannelAdminService admin, AdminAuditWriter audit, ObjectMapper mapper) {
        this.admin = admin;
        this.audit = audit;
        this.mapper = mapper;
    }

    /** 仅对已核证的 OpenAI 兼容协议请求 /models；任何失败都不改写渠道目录或启用状态。 */
    public SyncResult syncModels(String channelId) {
        ChannelRow channel = admin.find(channelId);
        requireOpenAIProtocol(channel);
        List<CatalogEntry> catalog = readCatalogStrict(channel.modelCatalogJson());
        String apiKey = admin.decryptKey(channel);
        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(stripTrailingSlash(channel.baseUrl()) + "/models"))
                .header("Authorization", "Bearer " + apiKey)
                .timeout(Duration.ofMillis(RetryPolicy.timeoutMs(channel.retryPolicyJson())))
                .GET()
                .build();
        HttpResponse<String> response;
        try {
            response = http.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw upstreamError("上游模型列表请求失败，请检查渠道连接或手动添加模型");
        } catch (IOException e) {
            throw upstreamError("上游模型列表请求失败，请检查渠道连接或手动添加模型");
        }
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw upstreamError("上游模型列表返回 HTTP " + response.statusCode())
                    .withProperty("http_status", response.statusCode());
        }
        return new SyncResult(channel.id(), Instant.now(), parseCandidates(response.body(), catalog));
    }

    /** 行锁串行化读改写；同 model_id 或同 upstream_model_id 均跳过，重复请求不写库、不追加审计。 */
    @Transactional
    public BatchResult addModels(String channelId, List<CatalogEntry> requested) {
        ChannelRow channel = admin.findForUpdate(channelId);
        List<CatalogEntry> catalog = readCatalogStrict(channel.modelCatalogJson());
        List<CatalogEntry> merged = new ArrayList<>(catalog);
        int added = 0;
        int skipped = 0;
        for (CatalogEntry model : requested) {
            if (model == null) {
                throw new IllegalArgumentException("models 元素必须是非空对象");
            }
            CatalogEntry entry = new CatalogEntry(model.modelId(), model.upstreamModelId());
            boolean duplicate = merged.stream().anyMatch(existing -> sameIdentifier(existing, entry));
            if (duplicate) {
                skipped++;
            } else {
                merged.add(entry);
                added++;
            }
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

    /** 移除平台模型映射；空目录明确不再参与路由，审计只记录模型标识与数量，不记录密钥。 */
    @Transactional
    public RemoveResult removeModel(String channelId, String modelId) {
        if (modelId == null || modelId.isBlank()) {
            throw new IllegalArgumentException("model_id 必须是非空字符串");
        }
        ChannelRow channel = admin.findForUpdate(channelId);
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

    private List<ModelCandidate> parseCandidates(String body, List<CatalogEntry> catalog) {
        final JsonNode root;
        try {
            root = mapper.readTree(body);
        } catch (Exception e) {
            throw upstreamError("上游模型列表响应格式无效");
        }
        if (root == null || !root.isObject() || !root.path("data").isArray()) {
            throw upstreamError("上游模型列表响应格式无效");
        }
        JsonNode data = root.path("data");
        if (data.isEmpty()) {
            throw upstreamError("上游模型列表为空");
        }
        Set<String> seen = new LinkedHashSet<>();
        List<ModelCandidate> candidates = new ArrayList<>();
        for (JsonNode model : data) {
            JsonNode id = model.path("id");
            if (!model.isObject() || !id.isTextual() || id.asText().isBlank()) {
                throw upstreamError("上游模型列表响应格式无效");
            }
            String normalized = id.asText().strip();
            if (!seen.add(normalized)) {
                continue;
            }
            boolean alreadyAdded = catalog.stream().anyMatch(
                    entry -> normalized.equals(entry.modelId()) || normalized.equals(entry.upstreamModelId()));
            candidates.add(new ModelCandidate(normalized, alreadyAdded));
        }
        return List.copyOf(candidates);
    }

    private void requireOpenAIProtocol(ChannelRow channel) {
        String protocol = ParamMapping.OPENAI;
        try {
            JsonNode mapping = mapper.readTree(channel.paramMappingJson());
            if (mapping == null || !mapping.isObject()) {
                throw new IllegalArgumentException("渠道参数映射无效");
            }
            JsonNode value = mapping.path("protocol");
            if (!value.isMissingNode() && !value.isNull()) {
                protocol = value.asText();
            }
        } catch (Exception ignored) {
            throw unsupportedSync();
        }
        if (!ParamMapping.OPENAI.equals(protocol)) {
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

    private static boolean sameIdentifier(CatalogEntry left, CatalogEntry right) {
        return left.modelId().equals(right.modelId()) || left.upstreamModelId().equals(right.upstreamModelId());
    }

    private static Map<String, Object> catalogSnapshot(List<CatalogEntry> catalog) {
        return Map.of("model_count", catalog.size(), "model_ids", modelIds(catalog));
    }

    private static List<String> modelIds(List<CatalogEntry> catalog) {
        return catalog.stream().map(CatalogEntry::modelId).toList();
    }

    private static ApiException upstreamError(String detail) {
        return new ApiException(ApiError.GATEWAY_UPSTREAM_ERROR, HttpStatus.BAD_REQUEST, detail);
    }

    private static String stripTrailingSlash(String url) {
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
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
