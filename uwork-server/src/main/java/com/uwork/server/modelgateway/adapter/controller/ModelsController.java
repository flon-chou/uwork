package com.uwork.server.modelgateway.adapter.controller;

import com.uwork.server.commerce.pricing.model.PriceDO;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.modelgateway.adapter.model.ModelAdapterMetadata;
import com.uwork.server.modelgateway.adapter.service.ModelAdapterService;
import com.uwork.server.modelgateway.adapter.service.ModelDisplayName;
import com.uwork.server.modelgateway.adapter.service.ModelWindowPolicy;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.modelgateway.adapter.service.ModelAdapterService.ModelSnapshot;
import com.uwork.server.modelgateway.adapter.dto.ModelView;
import com.uwork.server.modelgateway.adapter.dto.ModelView.EffectivePrice;
import com.uwork.server.common.ClockHolder;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/** 模型目录消费面：业务默认值、平台适配元数据与生效价格。 */
@RestController
public class ModelsController {

    private final ModelAdapterService models;
    private final com.uwork.server.commerce.pricing.service.PriceQueryService prices;
    private final ClockHolder clock;
    private final SessionResolver sessionAuth;

    public ModelsController(
            ModelAdapterService models,
            com.uwork.server.commerce.pricing.service.PriceQueryService prices,
            ClockHolder clock,
            SessionResolver sessionAuth) {
        this.models = models;
        this.prices = prices;
        this.clock = clock;
        this.sessionAuth = sessionAuth;
    }

    @GetMapping("/api/v1/models")
    List<ModelView> listModels(
            @RequestHeader(value = "Authorization", required = false) String authorization) {
        sessionAuth.resolve(authorization);
        Map<String, EffectivePrice> priceByModel = effectivePrices();
        return models.snapshots().stream()
                .map(snapshot -> toView(snapshot, priceByModel.get(snapshot.modelId())))
                .toList();
    }

    private ModelView toView(ModelSnapshot snapshot, EffectivePrice price) {
        ModelAdapterMetadata metadata = snapshot.metadata();
        OverlayDO overlay = snapshot.overlay();
        String defaultLevel = overlay == null
                ? metadata == null ? "medium" : metadata.defaultLevel()
                : overlay.defaultLevel();
        Integer defaultWindowTokens = ModelWindowPolicy
                .defaultWindowTokens(metadata == null ? null : metadata.contextSize());
        String displayGroup = metadata == null ? snapshot.provider() : metadata.provider();
        String label = overlay != null && overlay.displayName() != null
                ? overlay.displayName()
                : ModelDisplayName.of(snapshot.modelId());
        return new ModelView(
                snapshot.modelId(),
                label,
                snapshot.provider(),
                metadata == null ? null : metadata.contextSize(),
                metadata == null ? List.of() : metadata.supportedLevels(),
                "ready".equals(snapshot.state()),
                displayGroup == null || displayGroup.isBlank() ? null : displayGroup,
                snapshot.sortOrder(),
                defaultLevel,
                defaultWindowTokens,
                metadata == null ? Map.of() : metadata.levelMap(),
                metadata != null && metadata.thinkingIneffectiveRisk(),
                price);
    }

    private Map<String, EffectivePrice> effectivePrices() {
        Map<String, EffectivePrice> result = new LinkedHashMap<>();
        for (PriceDO row : prices.listEffective(clock.now())) {
            EffectivePrice candidate = new EffectivePrice(
                    row.rateVersion(), row.inputPerKtok(), row.outputPerKtok(), row.cacheReadPerKtok(),
                    row.cacheWritePerKtok(), row.minChargeCredits(), row.cacheInPromptTokens());
            EffectivePrice existing = result.get(row.modelId());
            if (existing == null || candidate.rate_version() > existing.rate_version()) {
                result.put(row.modelId(), candidate);
            }
        }
        return new LinkedHashMap<>(result);
    }
}
