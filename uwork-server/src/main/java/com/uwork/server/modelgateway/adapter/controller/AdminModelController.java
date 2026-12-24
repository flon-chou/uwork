package com.uwork.server.modelgateway.adapter.controller;

import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.adapter.service.ModelDisplayName;
import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.service.OverlayAdminService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService.ModelSnapshot;
import com.uwork.server.modelgateway.adapter.dto.AdminModelView;
import com.uwork.server.modelgateway.adapter.dto.AdminModelView.ProviderPriceView;
import com.uwork.server.modelgateway.adapter.dto.AdminModelView.TimeBandView;
import com.uwork.server.modelgateway.adapter.dto.AdminModelView.TierView;
import com.uwork.server.modelgateway.adapter.dto.ModelDefaultsRequest;
import com.uwork.server.common.ClockHolder;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 管理端模型聚合与默认体验维护入口。 */
@RestController
@RequestMapping("/api/v1/admin/models")
public class AdminModelController {

    private static final Set<String> DEFAULT_FIELDS =
            Set.of("is_available", "default_level", "display_name");

    private final ModelCatalogService models;
    private final OverlayAdminService overlayAdmin;
    private final PriceModelQueryService prices;
    private final ClockHolder clock;
    private final ProviderIconService icons;
    private final com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService syncSnapshots;

    public AdminModelController(
            ModelCatalogService models,
            OverlayAdminService overlayAdmin,
            PriceModelQueryService prices,
            ClockHolder clock,
            ProviderIconService icons,
            com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService syncSnapshots) {
        this.models = models;
        this.overlayAdmin = overlayAdmin;
        this.prices = prices;
        this.clock = clock;
        this.icons = icons;
        this.syncSnapshots = syncSnapshots;
    }

    @GetMapping
    public List<tools.jackson.databind.node.ObjectNode> list(HttpServletRequest request) {
        Instant now = clock.now();
        var enrich = syncSnapshots.adminEnricher();
        return models.snapshots().stream()
                .map(snapshot -> enrich.apply(snapshot.modelId(), toView(snapshot, now, request))).toList();
    }

    // 平台模型 ID 可含多个斜杠，编码进路径段会在到达应用前被拒（400）：按模型寻址一律走 model_id
    // 查询参数（required=false，缺失或空白在触达目录前即拒绝，不落到「模型不存在」的 404）。
    @PutMapping("/defaults")
    tools.jackson.databind.node.ObjectNode updateDefaults(
            @RequestParam(value = "model_id", required = false) String modelId,
            @RequestBody JsonNode body,
            HttpServletRequest request) {
        requireModelId(modelId);
        ModelDefaultsRequest defaults = parse(body);
        models.snapshot(modelId);
        overlayAdmin.publish(
                modelId, defaults.isAvailable(), defaults.defaultLevel(),
                defaults.displayName(), defaults.displayNamePresent());
        Instant now = clock.now();
        return syncSnapshots.adminEnrich(modelId, toView(models.snapshot(modelId), now, request));
    }

    private AdminModelView toView(ModelSnapshot snapshot, Instant now, HttpServletRequest request) {
        OverlayDO overlay = snapshot.overlay();
        ModelPriceVersionDO price = prices.findEffectiveModelPrice(snapshot.modelId(), now).orElse(null);
        String defaultLevel = overlay == null ? null : overlay.defaultLevel();
        ProviderPriceVersionDO providerPrice = prices.findLatestProviderPrice(snapshot.modelId()).orElse(null);
        ProviderPriceView providerView = providerPrice == null ? null : toProviderView(providerPrice);
        String displayNameOverride = overlay == null ? null : overlay.displayName();
        String label = displayNameOverride != null
                ? displayNameOverride
                : ModelDisplayName.of(snapshot.modelId());
        var descriptor = snapshot.descriptor();
        return new AdminModelView(
                snapshot.modelId(),
                label,
                displayNameOverride,
                snapshot.provider(),
                icons.iconUrl(snapshot.provider(), request),
                snapshot.state(),
                snapshot.defaultState(),
                snapshot.reason(),
                snapshot.defaultReason(),
                overlay != null && overlay.isAvailable(),
                defaultLevel,
                descriptor.purpose().code(),
                descriptor.billingProfile().code(),
                descriptor.dimensionOptions(),
                descriptor.dimensionDefault(),
                descriptor.effectiveDimension(),
                descriptor.source().name().toLowerCase(),
                descriptor.priceTypeBindings(),
                price == null ? null : price.rateVersion(),
                price == null ? null : price.effectiveFrom(),
                price == null ? null : price.effectiveTo(),
                prices.findNextUpcoming(snapshot.modelId(), now)
                        .map(ModelPriceVersionDO::effectiveFrom)
                        .orElse(null),
                price == null ? null : price.coefficient(),
                price == null ? null : price.exchangeRatio(),
                price == null ? null : price.minChargeCredits(),
                price == null ? null : price.inputUncachedCreditsPerMtok(),
                price == null ? null : price.cacheReadCreditsPerMtok(),
                price == null ? null : price.cacheWriteCreditsPerMtok(),
                price == null ? null : price.outputCreditsPerMtok(),
                price == null ? null : price.thinkingOutputCreditsPerMtok(),
                providerView,
                snapshot.channelIds());
    }

    private ProviderPriceView toProviderView(ProviderPriceVersionDO provider) {
        List<TierView> tiers = prices.tiers(provider.modelId(), provider.rateVersion()).stream()
                .map(AdminModelController::toTier)
                .toList();
        List<TimeBandView> bands = prices.timeBands(provider.modelId(), provider.rateVersion()).stream()
                .map(AdminModelController::toTimeBand)
                .toList();
        return new ProviderPriceView(
                provider.rateVersion(),
                provider.currency(),
                provider.priceUnit(),
                provider.billingProfile().code(),
                provider.inputUncachedState().code(),
                provider.inputUncachedPrice(),
                provider.cacheReadState().code(),
                provider.cacheReadPrice(),
                provider.cacheWriteState().code(),
                provider.cacheWritePrice(),
                provider.outputState().code(),
                provider.outputPrice(),
                provider.thinkingOutputPrice(),
                tiers,
                bands);
    }

    private static TierView toTier(ProviderPriceTierDO tier) {
        return new TierView(
                tier.upToInputTokens(), tier.inputUncachedPrice(), tier.cacheReadPrice(),
                tier.cacheWritePrice(), tier.outputPrice());
    }

    private static TimeBandView toTimeBand(ProviderPriceTimeBandDO band) {
        return new TimeBandView(
                band.bandName(), band.bandStart().toString(), band.bandEnd().toString(),
                band.weekdays(), band.inputUncachedPrice(),
                band.cacheReadPrice(), band.cacheWritePrice(), band.outputPrice());
    }

    private static ModelDefaultsRequest parse(JsonNode body) {
        if (body == null || !body.isObject()) {
            throw rejected("默认体验请求必须是 JSON 对象");
        }
        List<String> unknown = new ArrayList<>();
        for (String field : body.propertyNames()) {
            if (!DEFAULT_FIELDS.contains(field)) {
                unknown.add(field);
            }
        }
        if (!unknown.isEmpty()) {
            throw rejected("默认体验请求含未登记字段：" + String.join(",", unknown));
        }
        JsonNode available = body.get("is_available");
        JsonNode level = body.get("default_level");
        if (available == null || !available.isBoolean()) {
            throw rejected("is_available 必须是布尔值");
        }
        if (level != null && !level.isNull() && (!level.isTextual() || level.asText().isBlank())) {
            throw rejected("default_level 必须是五档之一或 null");
        }
        boolean displayNamePresent = body.has("display_name");
        JsonNode displayName = body.get("display_name");
        if (displayNamePresent && !displayName.isTextual()) {
            throw rejected("display_name 必须是字符串");
        }
        return new ModelDefaultsRequest(
                available.asBoolean(), level == null || level.isNull() ? null : level.asText(),
                displayNamePresent ? displayName.asText() : null, displayNamePresent);
    }

    private static ApiException rejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }

    /** model_id 经查询参数寻址：缺失或空白先于请求体与目录查询被拒，避免落到「模型不存在」的 404。 */
    private static void requireModelId(String modelId) {
        if (modelId == null || modelId.isBlank()) {
            throw new IllegalArgumentException("model_id 必须是非空字符串");
        }
    }
}
