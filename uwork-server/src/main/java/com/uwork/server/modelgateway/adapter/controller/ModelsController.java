package com.uwork.server.modelgateway.adapter.controller;

import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.modelgateway.adapter.dto.ModelView;
import com.uwork.server.modelgateway.adapter.dto.ModelView.EffectivePrice;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService.ModelSnapshot;
import com.uwork.server.modelgateway.adapter.service.ModelDisplayName;
import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.SessionResolver;
import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/** 模型目录消费面：部署状态、商业配置与生效价格。 */
@RestController
public class ModelsController {

    private final ModelCatalogService models;
    private final PriceModelQueryService prices;
    private final ClockHolder clock;
    private final SessionResolver sessionAuth;
    private final ProviderIconService icons;
    private final com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService syncSnapshots;

    public ModelsController(
            ModelCatalogService models,
            PriceModelQueryService prices,
            ClockHolder clock,
            SessionResolver sessionAuth,
            ProviderIconService icons,
            com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService syncSnapshots) {
        this.models = models;
        this.prices = prices;
        this.clock = clock;
        this.sessionAuth = sessionAuth;
        this.icons = icons;
        this.syncSnapshots = syncSnapshots;
    }

    @GetMapping("/api/v1/models")
    List<tools.jackson.databind.node.ObjectNode> listModels(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            HttpServletRequest request) {
        sessionAuth.resolve(authorization);
        Map<String, EffectivePrice> priceByModel = effectivePrices();
        var enrich = syncSnapshots.catalogEnricher();
        return models.snapshots().stream()
                .map(snapshot -> enrich.apply(snapshot.modelId(),
                        toView(snapshot, priceByModel.get(snapshot.modelId()), request)))
                .toList();
    }

    private ModelView toView(ModelSnapshot snapshot, EffectivePrice price, HttpServletRequest request) {
        OverlayDO overlay = snapshot.overlay();
        // 有效默认档由快照/运营覆盖/预置与回落规则在 enricher 中计算（无档位时为空）
        String defaultLevel = overlay == null ? null : overlay.defaultLevel();
        String label = overlay != null && overlay.displayName() != null
                ? overlay.displayName()
                : ModelDisplayName.of(snapshot.modelId());
        String displayGroup = snapshot.provider();
        var descriptor = snapshot.descriptor();
        return new ModelView(
                snapshot.modelId(),
                label,
                snapshot.provider(),
                icons.iconUrl(snapshot.provider(), request),
                "ready".equals(snapshot.state()),
                displayGroup == null || displayGroup.isBlank() ? null : displayGroup,
                snapshot.sortOrder(),
                defaultLevel,
                descriptor.purpose().code(),
                descriptor.billingProfile().code(),
                descriptor.dimensionOptions(),
                descriptor.dimensionDefault(),
                price);
    }

    private Map<String, EffectivePrice> effectivePrices() {
        Map<String, EffectivePrice> result = new LinkedHashMap<>();
        for (ModelPriceVersionDO row : prices.listEffective(clock.now())) {
            var providerPrice = prices.findProviderPrice(row.modelId(), row.rateVersion()).orElse(null);
            if (row.billingProfile() == com.uwork.server.common.BillingProfile.UNKNOWN
                    || !PriceModelCalculator.isComplete(providerPrice, row.billingProfile())) {
                continue; // 未补齐原价维度或历史未知 profile 不入可见平台价（客户端显示「价格未配置」）
            }
            EffectivePrice candidate = new EffectivePrice(
                    row.rateVersion(), row.effectiveFrom(), row.effectiveTo(),
                    row.inputUncachedCreditsPerMtok(), row.cacheReadCreditsPerMtok(),
                    row.cacheWriteCreditsPerMtok(), row.outputCreditsPerMtok(),
                    row.thinkingOutputCreditsPerMtok(), row.minChargeCredits());
            EffectivePrice existing = result.get(row.modelId());
            if (existing == null || candidate.rate_version() > existing.rate_version()) {
                result.put(row.modelId(), candidate);
            }
        }
        return new LinkedHashMap<>(result);
    }
}
