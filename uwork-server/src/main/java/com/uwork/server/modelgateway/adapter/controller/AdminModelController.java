package com.uwork.server.modelgateway.adapter.controller;

import com.uwork.server.commerce.pricing.model.PriceBandDO;
import com.uwork.server.commerce.pricing.model.PriceDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceDO;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.modelgateway.adapter.model.ModelAdapterMetadata;
import com.uwork.server.modelgateway.adapter.service.ModelAdapterService;
import com.uwork.server.modelgateway.adapter.service.ModelDisplayName;
import com.uwork.server.modelgateway.adapter.service.ModelWindowPolicy;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.service.OverlayAdminService;
import com.uwork.server.commerce.pricing.dto.PricingView;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.modelgateway.adapter.service.ModelAdapterService.ModelSnapshot;
import com.uwork.server.modelgateway.adapter.dto.AdminModelView;
import com.uwork.server.modelgateway.adapter.dto.AdminModelView.ProviderCost;
import com.uwork.server.modelgateway.adapter.dto.ModelDefaultsRequest;
import com.uwork.server.commerce.pricing.service.ReferencePriceMaterializer;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.dto.PricingView.TimeBandEntry;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 管理端模型聚合与默认体验维护入口。 */
@RestController
@RequestMapping("/api/v1/admin/models")
public class AdminModelController {

    private static final Set<String> DEFAULT_FIELDS =
            Set.of("is_available", "default_level", "display_name");

    private final ModelAdapterService models;
    private final OverlayAdminService overlayAdmin;
    private final com.uwork.server.commerce.pricing.service.PriceQueryService prices;
    private final ClockHolder clock;

    public AdminModelController(
            ModelAdapterService models,
            OverlayAdminService overlayAdmin,
            com.uwork.server.commerce.pricing.service.PriceQueryService prices,
            ClockHolder clock) {
        this.models = models;
        this.overlayAdmin = overlayAdmin;
        this.prices = prices;
        this.clock = clock;
    }

    @GetMapping
    public List<AdminModelView> list() {
        Instant now = clock.now();
        return models.snapshots().stream().map(snapshot -> toView(snapshot, now)).toList();
    }

    @PutMapping("/{model_id}/defaults")
    AdminModelView updateDefaults(@PathVariable("model_id") String modelId, @RequestBody JsonNode body) {
        ModelDefaultsRequest request = parse(body);
        models.snapshot(modelId);
        overlayAdmin.publish(
                modelId, request.isAvailable(), request.defaultLevel(),
                request.displayName(), request.displayNamePresent());
        Instant now = clock.now();
        return toView(models.snapshot(modelId), now);
    }

    private AdminModelView toView(ModelSnapshot snapshot, Instant now) {
        ModelAdapterMetadata metadata = snapshot.metadata();
        OverlayDO overlay = snapshot.overlay();
        PriceDO price = prices.findEffective(snapshot.modelId(), now).orElse(null);
        String defaultLevel = overlay == null
                ? metadata == null ? "medium" : metadata.defaultLevel()
                : overlay.defaultLevel();
        Integer defaultWindowTokens = ModelWindowPolicy
                .defaultWindowTokens(metadata == null ? null : metadata.contextSize());
        List<TimeBandEntry> bands = price == null
                ? List.of()
                : prices.listEffectiveBands(price.modelId(), price.rateVersion(), now).stream()
                        .map(AdminModelController::toBand)
                        .toList();
        List<ProviderCost> providerCosts = prices
                .listCurrentAndUpcomingProviderPrices(snapshot.modelId(), now)
                .stream()
                .map(AdminModelController::toProviderCost)
                .toList();
        String displayNameOverride = overlay == null ? null : overlay.displayName();
        String label = displayNameOverride != null
                ? displayNameOverride
                : ModelDisplayName.of(snapshot.modelId());
        return new AdminModelView(
                snapshot.modelId(),
                label,
                displayNameOverride,
                snapshot.provider(),
                metadata == null ? null : metadata.contextSize(),
                metadata == null ? List.of() : metadata.supportedLevels(),
                snapshot.state(),
                overlay != null && overlay.isAvailable(),
                defaultLevel,
                defaultWindowTokens,
                metadata == null ? null : metadata.defaultLevel(),
                price == null ? null : price.minChargeCredits(),
                price == null ? null : price.rateVersion(),
                price == null ? null : ReferencePriceMaterializer.referencePrice(dimensions(price)),
                price == null ? null : price.inputPerKtok(),
                price == null ? null : price.outputPerKtok(),
                price == null ? null : price.cacheReadPerKtok(),
                price == null ? null : price.cacheWritePerKtok(),
                price == null ? null : price.cacheInPromptTokens(),
                prices.findNextUpcoming(snapshot.modelId(), now)
                        .map(PriceDO::effectiveFrom)
                        .orElse(null),
                bands,
                providerCosts,
                snapshot.channelIds());
    }

    private static DimensionPrices dimensions(PriceDO price) {
        return new DimensionPrices(
                price.inputPerKtok(), price.outputPerKtok(), price.cacheReadPerKtok(),
                price.cacheWritePerKtok());
    }

    private static TimeBandEntry toBand(PriceBandDO band) {
        return new TimeBandEntry(
                band.id(), band.bandStart().toString(), band.bandEnd().toString(), band.weekdays(),
                band.pricingMode(), band.multiplier(), band.inputPerKtok(), band.outputPerKtok(),
                band.cacheReadPerKtok(), band.cacheWritePerKtok(), band.rateVersion(),
                band.effectiveFrom(), band.effectiveTo());
    }

    private static ProviderCost toProviderCost(ProviderPriceDO cost) {
        return new ProviderCost(
                cost.provider(), cost.modelId(), cost.currency(), cost.inputPerMtok(),
                cost.outputPerMtok(), cost.cacheReadPerMtok(), cost.cacheWritePerMtok(),
                cost.effectiveFrom(), cost.effectiveTo());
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
        if (level == null || !level.isTextual() || level.asText().isBlank()) {
            throw rejected("default_level 必须是非空字符串");
        }
        boolean displayNamePresent = body.has("display_name");
        JsonNode displayName = body.get("display_name");
        if (displayNamePresent && !displayName.isTextual()) {
            throw rejected("display_name 必须是字符串");
        }
        return new ModelDefaultsRequest(
                available.asBoolean(), level.asText(),
                displayNamePresent ? displayName.asText() : null, displayNamePresent);
    }

    private static ApiException rejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }
}
