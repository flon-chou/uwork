package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.commerce.pricing.model.PriceDO;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.commerce.pricing.dao.PriceRepository;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

/** 平台模型部署目录与商业就绪状态。 */
@Service
public class ModelCatalogService implements com.uwork.server.commerce.model.ModelReadiness {

    private final ObjectMapper mapper;
    private final OverlayRepository overlays;
    private final ChannelRepository channels;
    private final PriceRepository prices;
    private final ClockHolder clock;

    public ModelCatalogService(
            ObjectMapper mapper,
            OverlayRepository overlays,
            ChannelRepository channels,
            PriceRepository prices,
            ClockHolder clock) {
        this.mapper = mapper;
        this.overlays = overlays;
        this.channels = channels;
        this.prices = prices;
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
        Set<String> deployed = new TreeSet<>(overlayByModel.keySet());
        for (ChannelDO channel : allChannels) {
            for (CatalogEntry entry : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
                deployed.add(entry.modelId());
            }
        }
        deployed.addAll(prices.listModelIds());

        Instant now = clock.now();
        List<ModelSnapshot> result = new ArrayList<>();
        for (String modelId : deployed) {
            result.add(snapshot(
                    modelId, result.size(), overlayByModel.get(modelId), allChannels, activeChannels, now));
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
        boolean inCatalog = allChannels.stream().anyMatch(channel -> containsModel(channel, modelId));
        boolean known = overlay != null || inCatalog || prices.listModelIds().contains(modelId);
        if (!known) {
            return Optional.empty();
        }
        List<ChannelDO> activeChannels = allChannels.stream()
                .filter(channel -> "active".equals(channel.status()))
                .toList();
        return Optional.of(snapshot(modelId, 0, overlay, allChannels, activeChannels, clock.now()));
    }

    private ModelSnapshot snapshot(
            String modelId,
            int sortOrder,
            OverlayDO overlay,
            List<ChannelDO> allChannels,
            List<ChannelDO> activeChannels,
            Instant now) {
        List<String> channelIds = new ArrayList<>();
        String provider = null;
        for (ChannelDO channel : allChannels) {
            if (containsModel(channel, modelId)) {
                if (provider == null) {
                    provider = channel.provider();
                }
                if ("active".equals(channel.status())) {
                    channelIds.add(channel.id());
                }
            }
        }
        if (provider == null) {
            provider = prices.findEffective(modelId, now).map(PriceDO::provider).orElse("");
        }

        String state;
        String reason;
        if (overlay != null && !overlay.isAvailable()) {
            state = "disabled";
            reason = "模型已下架";
        } else if (overlay == null) {
            state = "pending_config";
            reason = "尚未配置业务默认值";
        } else if (channelIds.isEmpty()) {
            state = "missing_channel";
            reason = "没有包含该模型的启用渠道";
        } else if (prices.findEffective(modelId, now).isEmpty()) {
            state = "missing_price";
            reason = "模型无生效用户价格";
        } else {
            boolean costReady = activeChannels.stream()
                    .filter(channel -> containsModel(channel, modelId))
                    .anyMatch(channel -> prices.findEffectiveProvider(channel.provider(), modelId, now).isPresent());
            if (costReady) {
                state = "ready";
                reason = null;
            } else {
                state = "missing_price";
                reason = "候选渠道无生效供应商成本价";
            }
        }
        return new ModelSnapshot(
                modelId, overlay, state, reason, provider == null ? "" : provider,
                List.copyOf(channelIds), sortOrder);
    }

    private boolean containsModel(ChannelDO channel, String modelId) {
        return ChannelJson.readCatalog(channel.modelCatalogJson(), mapper).stream()
                .anyMatch(entry -> modelId.equals(entry.modelId()));
    }

    public void requireReady(String modelId) {
        requireReady(modelId, false);
    }

    public void requireGatewayReady(String modelId) {
        requireReady(modelId, true);
    }

    private void requireReady(String modelId, boolean gateway) {
        Optional<ModelSnapshot> found = findSnapshot(modelId);
        if (found.isPresent() && "ready".equals(found.get().state())) {
            return;
        }
        String reason = found.isPresent() ? found.get().reason() : "模型不在平台目录";
        String state = found.isPresent() ? found.get().state() : "not_deployed";
        ApiException error = gateway
                ? new ApiException(
                        ApiError.GATEWAY_MODEL_NOT_FOUND,
                        HttpStatus.NOT_FOUND,
                        "模型不可用：" + reason)
                : new ApiException(
                        ApiError.MODEL_NOT_READY,
                        HttpStatus.CONFLICT,
                        "模型未就绪：" + reason);
        throw error.withProperty("reason", reason).withProperty("model_state", state);
    }

    public record ModelSnapshot(
            String modelId,
            OverlayDO overlay,
            String state,
            String reason,
            String provider,
            List<String> channelIds,
            int sortOrder) {}
}
