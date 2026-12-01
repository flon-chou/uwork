package com.uwork.server.modelgateway.channel.controller;

import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.service.ChannelAdminService;
import com.uwork.server.modelgateway.channel.service.ChannelModelSyncService;
import com.uwork.server.modelgateway.channel.dto.ChannelModelPatchRequest;
import com.uwork.server.modelgateway.channel.dto.ChannelResponse;
import com.uwork.server.modelgateway.adapter.dto.ModelBatchRequest;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 渠道模型管理入口（软件设计 §6.9）；operator 鉴权由 /api/v1/admin/** 拦截器统一收口。 */
@RestController
@RequestMapping("/api/v1/admin/channels/{id}/models")
public class ChannelModelController {

    private final ChannelModelSyncService syncService;
    private final ChannelAdminService channelAdmin;
    private final ProviderIconService icons;
    private final tools.jackson.databind.ObjectMapper mapper;

    public ChannelModelController(
            ChannelModelSyncService syncService,
            ChannelAdminService channelAdmin,
            ProviderIconService icons,
            tools.jackson.databind.ObjectMapper mapper) {
        this.syncService = syncService;
        this.channelAdmin = channelAdmin;
        this.icons = icons;
        this.mapper = mapper;
    }

    @PostMapping("/sync")
    ChannelModelSyncService.SyncResult sync(@PathVariable String id) {
        return syncService.syncModels(id);
    }

    @PostMapping
    ChannelModelSyncService.BatchResult add(
            @PathVariable String id, @Valid @RequestBody ModelBatchRequest request) {
        return syncService.addModels(id, request.models());
    }

    @PatchMapping("/{model_id}")
    ChannelResponse updateUpstreamId(
            @PathVariable String id,
            @PathVariable("model_id") String modelId,
            @Valid @RequestBody ChannelModelPatchRequest request,
            jakarta.servlet.http.HttpServletRequest httpRequest) {
        syncService.updateModel(id, modelId, request.upstream_model_id(), request.capabilities());
        ChannelDO row = channelAdmin.find(id);
        return ChannelResponse.of(row, channelAdmin.providerLabel(row.provider()),
                icons.iconUrl(row.provider(), httpRequest),
                channelAdmin.runtimeConfig(row).baseUrl(), mapper);
    }

    @DeleteMapping("/{model_id}")
    ChannelModelSyncService.RemoveResult remove(
            @PathVariable String id, @PathVariable("model_id") String modelId) {
        return syncService.removeModel(id, modelId);
    }
}
