package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.commerce.model.ModelClassification;
import com.uwork.server.commerce.model.ModelKind;
import com.uwork.server.commerce.model.PricingScheme;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** 平台模型部署目录与商业就绪状态（价格维度未补齐/系数未填/向量维度未补齐为告警态，模型不可用）。 */
@Service
public class ModelCatalogService implements com.uwork.server.commerce.model.ModelReadiness {

    private final ObjectMapper mapper;
    private final OverlayRepository overlays;
    private final ChannelRepository channels;
    private final PriceModelQueryService prices;
    private final ModelSyncRepository snapshots;
    private final ModelDefaultsRepository defaults;
    private final ClockHolder clock;

    public ModelCatalogService(
            ObjectMapper mapper,
            OverlayRepository overlays,
            ChannelRepository channels,
            PriceModelQueryService prices,
            ModelSyncRepository snapshots,
            ModelDefaultsRepository defaults,
            ClockHolder clock) {
        this.mapper = mapper;
        this.overlays = overlays;
        this.channels = channels;
        this.prices = prices;
        this.snapshots = snapshots;
        this.defaults = defaults;
        this.clock = clock;
    }

    public List<ModelSnapshot> snapshots() {
        java.util.Map<String, OverlayDO> overlayByModel = new LinkedHashMap<>();
        for (OverlayDO row : overlays.list()) {
            overlayByModel.put(row.modelId(), row);
        }
        List<ChannelDO> allChannels = channels.list();
        List<ChannelDO> activeChannels = allChannels.stream()
                .filter(channel -> "active".equals(channel.status()))
                .toList();
        // 目录成员只认渠道目录：覆盖层/价格只做补充，不决定成员，避免移除模型后残留 0 渠道幽灵行
        Set<String> deployed = new TreeSet<>();
        for (ChannelDO channel : allChannels) {
            for (CatalogEntry entry : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
                deployed.add(entry.modelId());
            }
        }

        Instant now = clock.now();
        java.util.Map<String, ObjectNode> snapshotByModel = snapshots.findAll();
        List<ModelSnapshot> result = new ArrayList<>();
        for (String modelId : deployed) {
            result.add(snapshot(
                    modelId, result.size(), overlayByModel.get(modelId), allChannels, activeChannels,
                    snapshotByModel.get(modelId), now));
        }
        return List.copyOf(result);
    }

    public ModelSnapshot snapshot(String modelId) {
        return findSnapshot(modelId)
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND,
                        "模型不在平台目录：" + modelId));
    }

    private Optional<ModelSnapshot> findSnapshot(String modelId) {
        OverlayDO overlay = overlays.find(modelId).orElse(null);
        List<ChannelDO> allChannels = channels.list();
        boolean inCatalog = allChannels.stream().anyMatch(channel -> matchingEntry(channel, modelId) != null);
        if (!inCatalog) {
            return Optional.empty();
        }
        List<ChannelDO> activeChannels = allChannels.stream()
                .filter(channel -> "active".equals(channel.status()))
                .toList();
        return Optional.of(snapshot(modelId, 0, overlay, allChannels, activeChannels,
                snapshots.find(modelId).orElse(null), clock.now()));
    }

    private ModelSnapshot snapshot(
            String modelId,
            int sortOrder,
            OverlayDO overlay,
            List<ChannelDO> allChannels,
            List<ChannelDO> activeChannels,
            JsonNode snapshotSource,
            Instant now) {
        List<String> channelIds = new ArrayList<>();
        String provider = null;
        CatalogEntry entry = null;
        for (ChannelDO channel : allChannels) {
            CatalogEntry matched = matchingEntry(channel, modelId);
            if (matched == null) {
                continue;
            }
            if (entry == null) {
                entry = matched;
            }
            if (provider == null) {
                provider = channel.provider();
            }
            if ("active".equals(channel.status())) {
                channelIds.add(channel.id());
            }
        }
        if (provider == null) {
            provider = providerOf(modelId);
        }
        ModelClassification classification = ModelClassification.classify(
                ModelSyncSnapshotService.effectiveCapabilities(entry, snapshotSource));
        ModelKind kind = classification.kind();
        boolean nonChat = kind != ModelKind.CHAT;
        boolean embeddingDimensionMissing = kind == ModelKind.EMBEDDING
                && ModelSyncSnapshotService.effectiveEmbeddingDimensions(snapshotSource) == null;

        String coreState;
        String coreReason;
        Optional<ModelPriceVersionDO> effective = prices.findEffectiveModelPrice(modelId, now);
        Optional<ProviderPriceVersionDO> latestProvider = prices.findLatestProviderPrice(modelId);
        if (channelIds.isEmpty()) {
            coreState = "missing_channel";
            coreReason = "没有包含该模型的启用渠道";
        } else if (effective.isEmpty()) {
            boolean hasAnyModelPrice = prices.findLatestModelPrice(modelId).isPresent();
            if (!hasAnyModelPrice && latestProvider.isPresent()) {
                coreState = "missing_coefficient";
                coreReason = "模型系数未填（尚未发布平台价版本）";
            } else {
                coreState = "missing_price";
                coreReason = hasAnyModelPrice ? "模型无当前生效平台价（存在未生效版本）" : "模型无生效平台价";
            }
        } else {
            Optional<PriceModelQueryService.EffectivePrice> pair = prices.effectiveAt(modelId, now);
            if (pair.isEmpty()) {
                coreState = "price_incomplete";
                coreReason = "缺少同版本供应商原价";
            } else if (!PriceModelCalculator.isComplete(pair.get().providerPrice())) {
                coreState = "price_incomplete";
                coreReason = "价格维度未补齐（存在未提供原价维度）";
            } else if (embeddingDimensionMissing) {
                coreState = "embedding_dimension_incomplete";
                coreReason = "向量模型维度未补齐";
            } else {
                coreState = "ready";
                coreReason = null;
            }
        }

        // 默认用途就绪不看上架（仅显式下架仍阻断）；非对话模型不参与上架，状态直接按运行就绪推导
        String defaultState;
        String defaultReason;
        if (overlay != null && !overlay.isAvailable()) {
            defaultState = "disabled";
            defaultReason = "模型已下架";
        } else {
            defaultState = coreState;
            defaultReason = coreReason;
        }
        String state;
        String reason;
        if (nonChat) {
            state = defaultState;
            reason = defaultReason;
        } else if (overlay != null && !overlay.isAvailable()) {
            state = "disabled";
            reason = "模型已下架";
        } else if (overlay == null) {
            state = "pending_config";
            reason = "尚未配置业务默认值";
        } else {
            state = coreState;
            reason = coreReason;
        }
        return new ModelSnapshot(
                modelId, overlay, state, reason, defaultState, defaultReason,
                provider == null ? "" : provider, List.copyOf(channelIds), sortOrder,
                kind, classification.pricingScheme());
    }

    private static String providerOf(String modelId) {
        int slash = modelId.indexOf('/');
        return slash > 0 ? modelId.substring(0, slash) : "";
    }

    private CatalogEntry matchingEntry(ChannelDO channel, String modelId) {
        for (CatalogEntry entry : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
            if (modelId.equals(entry.modelId())) {
                return entry;
            }
        }
        return null;
    }

    public void requireReady(String modelId) {
        Optional<ModelSnapshot> found = findSnapshot(modelId);
        if (found.isPresent() && "ready".equals(found.get().state())) {
            return;
        }
        String reason = found.isPresent() ? found.get().reason() : "模型不在平台目录";
        String state = found.isPresent() ? found.get().state() : "not_deployed";
        throw notReady(reason, state);
    }

    /** 平台默认模型（记忆模型/向量模型/重排模型）就绪：渠道启用、价格与维度齐备，不要求上架；显式下架仍拒绝。 */
    public void requireDefaultReady(String modelId) {
        Optional<ModelSnapshot> found = findSnapshot(modelId);
        if (found.isPresent() && "ready".equals(found.get().defaultState())) {
            return;
        }
        String reason = found.isPresent() ? found.get().defaultReason() : "模型不在平台目录";
        String state = found.isPresent() ? found.get().defaultState() : "not_deployed";
        throw notReady(reason, state);
    }

    public void requireDefaultReady(String modelId, ModelKind expectedKind) {
        Optional<ModelSnapshot> found = findSnapshot(modelId);
        if (found.isPresent() && found.get().kind() != expectedKind) {
            throw notReady("模型类型不符：需要 " + expectedKind, "kind_mismatch");
        }
        requireDefaultReady(modelId);
    }

    public void requireGatewayReady(String modelId) {
        Optional<ModelSnapshot> found = findSnapshot(modelId);
        if (found.isPresent()) {
            ModelSnapshot snapshot = found.get();
            if ("ready".equals(snapshot.state())) {
                return;
            }
            if ("ready".equals(snapshot.defaultState()) && isConfiguredDefault(modelId)) {
                return;
            }
            throw gatewayNotReady(snapshot.reason(), snapshot.state());
        }
        throw gatewayNotReady("模型不在平台目录", "not_deployed");
    }

    public void requireGatewayReady(String modelId, ModelKind expectedKind) {
        Optional<ModelSnapshot> found = findSnapshot(modelId);
        if (found.isPresent() && found.get().kind() != expectedKind) {
            throw gatewayNotReady("模型类型不符：需要 " + expectedKind, "kind_mismatch");
        }
        requireGatewayReady(modelId);
    }

    private boolean isConfiguredDefault(String modelId) {
        return defaults.findLatest()
                .map(row -> modelId.equals(row.memoryModelId())
                        || modelId.equals(row.embeddingModelId())
                        || modelId.equals(row.rerankModelId()))
                .orElse(false);
    }

    @Override
    public List<String> platformDefaultModelIds() {
        return defaults.findLatest()
                .map(row -> java.util.stream.Stream.of(
                                row.memoryModelId(), row.embeddingModelId(), row.rerankModelId())
                        .filter(id -> id != null && !id.isBlank())
                        .toList())
                .orElse(List.of());
    }

    private static ApiException notReady(String reason, String state) {
        return new ApiException(ApiError.MODEL_NOT_READY, HttpStatus.CONFLICT, "模型未就绪：" + reason)
                .withProperty("reason", reason)
                .withProperty("model_state", state);
    }

    private static ApiException gatewayNotReady(String reason, String state) {
        return new ApiException(ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND, "模型不可用：" + reason)
                .withProperty("reason", reason)
                .withProperty("model_state", state);
    }

    public record ModelSnapshot(
            String modelId,
            OverlayDO overlay,
            String state,
            String reason,
            String defaultState,
            String defaultReason,
            String provider,
            List<String> channelIds,
            int sortOrder,
            ModelKind kind,
            PricingScheme pricingScheme) {}
}
