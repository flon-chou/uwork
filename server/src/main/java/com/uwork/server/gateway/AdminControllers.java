package com.uwork.server.gateway;

import tools.jackson.databind.JsonNode;
import com.uwork.server.gateway.ChannelProbeService.ProbeResult;
import com.uwork.server.gateway.ChannelRepository.ChannelRow;
import com.uwork.server.gateway.dto.ChannelCreateRequest;
import com.uwork.server.gateway.dto.ChannelPatchRequest;
import com.uwork.server.gateway.dto.ChannelResponse;
import com.uwork.server.gateway.dto.OverlayUpsertRequest;
import jakarta.validation.Valid;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 管理发布入口（/api/v1/admin/**，端点登记=软件设计 §6.9；P-9：阶段 2 无鉴权面，仅 dev profile 本机使用，
 * platform_role 与 console 随阶段 3 接入）。全部写操作落审计行。
 */
@RestController
@RequestMapping("/api/v1/admin")
public class AdminControllers {

    private final ChannelAdminService channelAdmin;
    private final ChannelProbeService probeService;
    private final OverlayAdminService overlayAdmin;
    private final tools.jackson.databind.ObjectMapper mapper;

    public AdminControllers(
            ChannelAdminService channelAdmin,
            ChannelProbeService probeService,
            OverlayAdminService overlayAdmin,
            tools.jackson.databind.ObjectMapper mapper) {
        this.channelAdmin = channelAdmin;
        this.probeService = probeService;
        this.overlayAdmin = overlayAdmin;
        this.mapper = mapper;
    }

    @PostMapping("/channels")
    ChannelResponse createChannel(@Valid @RequestBody ChannelCreateRequest request) {
        ChannelRow row = channelAdmin.create(
                request.name(),
                request.provider(),
                request.base_url(),
                request.api_key(),
                request.priority(),
                request.weight(),
                request.retry_policy(),
                request.param_mapping(),
                request.model_catalog(),
                request.status());
        return toResponse(channelAdmin.find(row.id()));
    }

    @GetMapping("/channels")
    List<ChannelResponse> listChannels() {
        return channelAdmin.listAll().stream().map(this::toResponse).toList();
    }

    @PatchMapping("/channels/{id}")
    ChannelResponse patchChannel(@PathVariable String id, @RequestBody ChannelPatchRequest request) {
        ChannelRow row = channelAdmin.patch(
                id,
                request.name(),
                request.provider(),
                request.base_url(),
                request.api_key(),
                request.priority(),
                request.weight(),
                request.retry_policy(),
                request.param_mapping(),
                request.model_catalog(),
                request.status());
        return toResponse(row);
    }

    @PostMapping("/channels/{id}/probe")
    ProbeResult probeChannel(@PathVariable String id) {
        ChannelRow row = channelAdmin.find(id);
        return probeService.probe(row);
    }

    @PutMapping("/model-overlays/{model_id}")
    Map<String, Object> publishOverlay(
            @PathVariable("model_id") String modelId, @RequestBody OverlayUpsertRequest request) {
        OverlayRepository.OverlayRow row = overlayAdmin.publish(
                modelId,
                request.is_available(),
                request.display_group(),
                request.sort_order(),
                request.default_level(),
                request.default_window_ratio(),
                request.level_map(),
                request.thinking_ineffective_risk());
        return Map.of(
                "model_id", row.modelId(),
                "is_available", row.isAvailable(),
                "display_group", row.displayGroup() == null ? "" : row.displayGroup(),
                "sort_order", row.sortOrder(),
                "default_level", row.defaultLevel(),
                "default_window_ratio", row.defaultWindowRatio(),
                "level_map", readTree(row.levelMapJson()),
                "thinking_ineffective_risk", row.thinkingIneffectiveRisk());
    }

    private JsonNode readTree(String json) {
        try {
            return mapper.readTree(json);
        } catch (Exception e) {
            return mapper.createObjectNode();
        }
    }

    private ChannelResponse toResponse(ChannelRow row) {
        return new ChannelResponse(
                row.id(),
                row.name(),
                row.provider(),
                row.baseUrl(),
                row.priority(),
                row.weight(),
                readTree(row.retryPolicyJson()),
                readTree(row.paramMappingJson()),
                readTree(row.modelCatalogJson()),
                row.status(),
                row.apiKeyCipher() != null && row.apiKeyCipher().length > 0,
                row.updatedAt() == null ? null : row.updatedAt().toInstant());
    }
}
