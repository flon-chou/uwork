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
import com.uwork.server.commerce.pricing.service.TimeBandAdminService;
import com.uwork.server.commerce.pricing.dto.BillingItemPublishRequest;
import com.uwork.server.commerce.pricing.dto.ModelPricePublishRequest;
import com.uwork.server.commerce.pricing.dto.ProviderPricePublishRequest;
import com.uwork.server.commerce.pricing.dto.TimeBandPublishRequest;
import jakarta.validation.Valid;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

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
    private final TimeBandAdminService timeBandAdmin;
    private final ProviderIconService icons;
    private final tools.jackson.databind.ObjectMapper mapper;

    public AdminChannelController(
            ChannelAdminService channelAdmin,
            ChannelPresetService channelPresets,
            ChannelProbeService probeService,
            ChannelPreflightService preflightService,
            PriceAdminService priceAdmin,
            TimeBandAdminService timeBandAdmin,
            ProviderIconService icons,
            tools.jackson.databind.ObjectMapper mapper) {
        this.channelAdmin = channelAdmin;
        this.channelPresets = channelPresets;
        this.probeService = probeService;
        this.preflightService = preflightService;
        this.priceAdmin = priceAdmin;
        this.timeBandAdmin = timeBandAdmin;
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
    Map<String, Object> publishModelPrice(@RequestBody ModelPricePublishRequest request) {
        var row = priceAdmin.publishModelPrice(
                request.model_id(),
                request.provider(),
                Boolean.TRUE.equals(request.cache_in_prompt_tokens()),
                request.input_credits_per_ktok(),
                request.output_credits_per_ktok(),
                request.cache_read_credits_per_ktok(),
                request.cache_write_credits_per_ktok(),
                request.min_charge_credits(),
                request.effective_from(),
                request.effective_to());
        return Map.of(
                "id", row.id(),
                "model_id", row.modelId(),
                "rate_version", row.rateVersion(),
                "effective_from", row.effectiveFrom(),
                "effective_to", row.effectiveTo() == null ? "" : row.effectiveTo());
    }

    @PostMapping("/provider-prices")
    Map<String, Object> publishProviderPrice(@RequestBody ProviderPricePublishRequest request) {
        priceAdmin.publishProviderPrice(
                request.provider(),
                request.model_id(),
                request.currency(),
                request.input_per_mtok(),
                request.output_per_mtok(),
                request.cache_read_per_mtok(),
                request.cache_write_per_mtok(),
                request.source_url(),
                request.effective_from(),
                request.effective_to());
        return Map.of("published", true);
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

    @PostMapping("/time-bands")
    Map<String, Object> publishTimeBand(@RequestBody TimeBandPublishRequest request) {
        var row = timeBandAdmin.publish(
                request.model_id(),
                request.band_start(),
                request.band_end(),
                request.weekdays(),
                request.pricing_mode(),
                request.multiplier(),
                request.input_credits_per_ktok(),
                request.output_credits_per_ktok(),
                request.cache_read_credits_per_ktok(),
                request.cache_write_credits_per_ktok(),
                request.rate_version(),
                request.effective_from(),
                request.effective_to());
        return Map.of(
                "id", row.id(),
                "model_id", row.modelId(),
                "rate_version", row.rateVersion(),
                "band", row.bandStart() + "-" + row.bandEnd());
    }

    private ChannelResponse toResponse(
            ChannelDO row, jakarta.servlet.http.HttpServletRequest request) {
        return ChannelResponse.of(row, channelAdmin.providerLabel(row.provider()),
                icons.iconUrl(row.provider(), request),
                channelAdmin.runtimeConfig(row).baseUrl(), mapper);
    }
}
