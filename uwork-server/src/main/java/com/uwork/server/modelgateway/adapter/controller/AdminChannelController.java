package com.uwork.server.modelgateway.adapter.controller;

import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.service.ChannelAdminService;
import com.uwork.server.modelgateway.channel.service.ChannelPreflightService;
import com.uwork.server.modelgateway.channel.service.ChannelPresetService;
import com.uwork.server.modelgateway.channel.service.ChannelProbeService;
import com.uwork.server.modelgateway.channel.service.ChannelProbeService.ProbeResult;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.dto.ChannelCreateRequest;
import com.uwork.server.modelgateway.channel.dto.ChannelPatchRequest;
import com.uwork.server.modelgateway.channel.dto.ChannelPreflightRequest;
import com.uwork.server.modelgateway.channel.dto.ChannelPresetView;
import com.uwork.server.modelgateway.channel.dto.ChannelResponse;
import com.uwork.server.commerce.pricing.service.PriceAdminService;
import com.uwork.server.commerce.pricing.service.ModelPriceAdminService;
import com.uwork.server.commerce.pricing.service.ProviderPriceAdminService;
import com.uwork.server.commerce.pricing.dto.BillingItemPublishRequest;
import com.uwork.server.commerce.pricing.dto.ModelPricePublishRequest;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.dto.ProviderPricePublishRequest;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import jakarta.validation.Valid;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * 管理发布入口（/api/v1/admin/**，端点登记=软件设计 §6.9；P-9：阶段 2 无鉴权面，仅 dev profile 本机使用，
 * platform_role 与 console 随阶段 3 接入）。全部写操作落审计行。
 */
@RestController
@RequestMapping("/api/v1/admin")
public class AdminChannelController {

    private final ChannelAdminService channelAdmin;
    private final ChannelPresetService channelPresets;
    private final ChannelProbeService probeService;
    private final ChannelPreflightService preflightService;
    private final PriceAdminService priceAdmin;
    private final ProviderPriceAdminService providerPriceAdmin;
    private final ModelPriceAdminService modelPriceAdmin;
    private final AuditPort audit;
    private final ProviderIconService icons;
    private final tools.jackson.databind.ObjectMapper mapper;

    public AdminChannelController(
            ChannelAdminService channelAdmin,
            ChannelPresetService channelPresets,
            ChannelProbeService probeService,
            ChannelPreflightService preflightService,
            PriceAdminService priceAdmin,
            ProviderPriceAdminService providerPriceAdmin,
            ModelPriceAdminService modelPriceAdmin,
            AuditPort audit,
            ProviderIconService icons,
            tools.jackson.databind.ObjectMapper mapper) {
        this.channelAdmin = channelAdmin;
        this.channelPresets = channelPresets;
        this.probeService = probeService;
        this.preflightService = preflightService;
        this.priceAdmin = priceAdmin;
        this.providerPriceAdmin = providerPriceAdmin;
        this.modelPriceAdmin = modelPriceAdmin;
        this.audit = audit;
        this.icons = icons;
        this.mapper = mapper;
    }

    @PostMapping("/channels")
    ChannelResponse createChannel(@Valid @RequestBody ChannelCreateRequest request,
            jakarta.servlet.http.HttpServletRequest httpRequest) {
        ChannelDO row = channelAdmin.create(
                request.name(),
                request.provider(),
                request.api_key(),
                request.custom_base_url(),
                request.custom_protocol());
        return toResponse(channelAdmin.find(row.id()), httpRequest);
    }

    @GetMapping("/channels")
    List<ChannelResponse> listChannels(jakarta.servlet.http.HttpServletRequest request) {
        return channelAdmin.listAll().stream().map(row -> toResponse(row, request)).toList();
    }

    @GetMapping("/channel-presets")
    List<ChannelPresetView> listChannelPresets(jakarta.servlet.http.HttpServletRequest request) {
        return channelPresets.list(request);
    }

    @PostMapping("/channels/preflight")
    ChannelPreflightService.PreflightResult preflightChannel(
            @Valid @RequestBody ChannelPreflightRequest request) {
        return preflightService.preflight(
                request.provider(),
                request.api_key(),
                request.custom_base_url(),
                request.custom_protocol());
    }

    @PatchMapping("/channels/{id}")
    ChannelResponse patchChannel(@PathVariable String id, @Valid @RequestBody ChannelPatchRequest request,
            jakarta.servlet.http.HttpServletRequest httpRequest) {
        ChannelDO row = channelAdmin.patch(
                id,
                request.name(),
                request.api_key(),
                request.custom_base_url(),
                request.custom_protocol(),
                request.status());
        return toResponse(row, httpRequest);
    }

    @PostMapping("/channels/{id}/probe")
    ProbeResult probeChannel(@PathVariable String id) {
        ChannelDO row = channelAdmin.find(id);
        return probeService.probe(row);
    }

    @PostMapping("/model-prices")
    Map<String, Object> publishModelPrice(@RequestBody JsonNode body) {
        ModelPricePublishRequest request = parseModelPriceRequest(body);
        ModelPriceVersionDO row = modelPriceAdmin.publish(
                request.model_id(),
                request.coefficient(),
                request.min_charge_credits(),
                request.effective_from());
        audit.write(
                "admin.price.published",
                "model_price",
                row.modelId(),
                null,
                Map.of("model_id", row.modelId(), "rate_version", row.rateVersion()));
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("id", row.id());
        response.put("model_id", row.modelId());
        response.put("rate_version", row.rateVersion());
        response.put("coefficient", row.coefficient());
        response.put("exchange_ratio", row.exchangeRatio());
        response.put("input_uncached_credits_per_mtok", row.inputUncachedCreditsPerMtok());
        response.put("cache_read_credits_per_mtok", row.cacheReadCreditsPerMtok());
        response.put("cache_write_credits_per_mtok", row.cacheWriteCreditsPerMtok());
        response.put("output_credits_per_mtok", row.outputCreditsPerMtok());
        response.put("thinking_output_credits_per_mtok", row.thinkingOutputCreditsPerMtok());
        response.put("min_charge_credits", row.minChargeCredits());
        response.put("effective_from", row.effectiveFrom());
        response.put("effective_to", row.effectiveTo());
        return response;
    }

    private static final java.util.Set<String> MODEL_PRICE_FIELDS =
            java.util.Set.of("model_id", "coefficient", "min_charge_credits", "effective_from");

    /** 兑换比例已删除为请求字段（平台级设置统一维护）：携带即按已删除字段拒绝，未登记字段同样拒绝。 */
    private static ModelPricePublishRequest parseModelPriceRequest(JsonNode body) {
        if (body == null || !body.isObject()) {
            throw new IllegalArgumentException("请求体必须是 JSON 对象");
        }
        if (body.has("exchange_ratio")) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED,
                    org.springframework.http.HttpStatus.BAD_REQUEST,
                    "请求含已删除字段：exchange_ratio（兑换比例由平台设置统一维护，发布时读取当前平台比例）");
        }
        for (String field : body.propertyNames()) {
            if (!MODEL_PRICE_FIELDS.contains(field)) {
                throw new ApiException(
                        ApiError.GATEWAY_PARAM_REJECTED,
                        org.springframework.http.HttpStatus.BAD_REQUEST,
                        "请求含未登记字段：" + field);
            }
        }
        JsonNode modelIdNode = body.path("model_id");
        String modelId = modelIdNode.isTextual() ? modelIdNode.asString() : null;
        if (modelId == null || modelId.isBlank()) {
            throw new IllegalArgumentException("model_id 必须是非空字符串");
        }
        JsonNode fromNode = body.path("effective_from");
        java.time.Instant effectiveFrom = null;
        if (!fromNode.isMissingNode() && !fromNode.isNull()) {
            if (!fromNode.isTextual()) {
                throw new IllegalArgumentException("effective_from 必须为 ISO-8601 时间");
            }
            try {
                effectiveFrom = java.time.Instant.parse(fromNode.asString());
            } catch (java.time.format.DateTimeParseException e) {
                throw new IllegalArgumentException("effective_from 必须为 ISO-8601 时间");
            }
        }
        return new ModelPricePublishRequest(
                modelId,
                decimalField(body, "coefficient"),
                decimalField(body, "min_charge_credits"),
                effectiveFrom);
    }

    private static java.math.BigDecimal decimalField(JsonNode body, String field) {
        JsonNode node = body.path(field);
        if (node.isMissingNode() || node.isNull()) {
            return null;
        }
        if (!node.isNumber()) {
            throw new IllegalArgumentException(field + " 必须是数字");
        }
        return node.decimalValue();
    }

    @PostMapping("/provider-prices")
    Map<String, Object> publishProviderPrice(@RequestBody ProviderPricePublishRequest request) {
        ProviderPriceInput input = new ProviderPriceInput(
                request.currency(),
                request.price_unit(),
                dimensionOrNull(request.input_uncached_state(), request.input_uncached_price()),
                dimensionOrNull(request.cache_read_state(), request.cache_read_price()),
                dimensionOrNull(request.cache_write_state(), request.cache_write_price()),
                dimensionOrNull(request.output_state(), request.output_price()),
                request.thinking_output_price(),
                request.tiers() == null ? List.of() : request.tiers().stream()
                        .map(tier -> new ProviderPriceInput.TierInput(
                                tier.up_to_input_tokens(), tier.input_uncached_price(),
                                tier.cache_read_price(), tier.cache_write_price(), tier.output_price()))
                        .toList(),
                request.time_bands() == null ? List.of() : request.time_bands().stream()
                        .map(band -> new ProviderPriceInput.TimeBandInput(
                                band.band_name(), band.band_start(), band.band_end(),
                                band.weekdays() == null ? List.of() : band.weekdays(),
                                band.input_uncached_price(), band.cache_read_price(),
                                band.cache_write_price(), band.output_price()))
                        .toList());
        ProviderPriceVersionDO row = providerPriceAdmin.publish(request.model_id(), input);
        audit.write(
                "admin.provider-price.published",
                "provider_price",
                row.modelId(),
                null,
                Map.of("model_id", row.modelId(), "rate_version", row.rateVersion()));
        return Map.of(
                "id", row.id(),
                "model_id", row.modelId(),
                "rate_version", row.rateVersion());
    }

    private static ProviderPriceInput.DimensionInput dimension(String state, java.math.BigDecimal price) {
        if (state == null) {
            throw new IllegalArgumentException("价格维度状态必填（priced/missing/declared_free）");
        }
        return new ProviderPriceInput.DimensionInput(PriceDimensionState.ofCode(state), price);
    }

    /** 两端均缺（输入单向模型的非适用维度）返回 null 交由方案归一；给价不给态按参数错拒绝。 */
    private static ProviderPriceInput.DimensionInput dimensionOrNull(String state, java.math.BigDecimal price) {
        if (state == null && price == null) {
            return null;
        }
        return dimension(state, price);
    }

    @PostMapping("/billing-items")
    Map<String, Object> publishBillingItem(@RequestBody BillingItemPublishRequest request) {
        priceAdmin.publishBillingItem(
                request.item_key(),
                request.credits_per_unit(),
                request.unit(),
                request.rate_version(),
                request.effective_from());
        return Map.of("published", true);
    }

    private ChannelResponse toResponse(
            ChannelDO row, jakarta.servlet.http.HttpServletRequest request) {
        return ChannelResponse.of(row, channelAdmin.providerLabel(row.provider()),
                icons.iconUrl(row.provider(), request),
                channelAdmin.runtimeConfig(row).baseUrl(), mapper);
    }
}
