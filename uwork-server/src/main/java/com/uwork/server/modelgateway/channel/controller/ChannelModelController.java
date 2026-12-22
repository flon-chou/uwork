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
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 渠道模型管理入口（软件设计 §6.9）；operator 鉴权由 /api/v1/admin/** 拦截器统一收口。 */
@RestController
@RequestMapping("/api/v1/admin/channels/{id}/models")
public class ChannelModelController {

    private final ChannelModelSyncService syncService;
    private final ChannelAdminService channelAdmin;
    private final ProviderIconService icons;
    private final tools.jackson.databind.ObjectMapper mapper;
    private final com.uwork.server.common.SessionResolver sessions;

    public ChannelModelController(
            ChannelModelSyncService syncService,
            ChannelAdminService channelAdmin,
            ProviderIconService icons,
            tools.jackson.databind.ObjectMapper mapper,
            com.uwork.server.common.SessionResolver sessions) {
        this.syncService = syncService;
        this.channelAdmin = channelAdmin;
        this.icons = icons;
        this.mapper = mapper;
        this.sessions = sessions;
    }

    @PostMapping("/sync")
    ChannelModelSyncService.SyncResult sync(@PathVariable String id) {
        return syncService.syncModels(id);
    }

    /** 最近一次成功同步的候选缓存（内存态；未同步过或连接已变化时 synced_at 为 null、candidates 为空）。 */
    @GetMapping("/candidates")
    ChannelModelSyncService.CandidatesResult candidates(@PathVariable String id) {
        return syncService.cachedCandidates(id);
    }

    @PostMapping("/resync")
    ChannelModelSyncService.ResyncResult resync(@PathVariable String id,
            @RequestParam(value = "model_id", required = false) String modelId,
            @org.springframework.web.bind.annotation.RequestHeader("Authorization") String authorization) {
        if (modelId != null && modelId.isBlank()) throw new IllegalArgumentException("model_id 不得为空白");
        String actor = sessions.resolve(authorization).accountId();
        // 先在锁外拉取上游，再持锁生成差异：上游请求不占用渠道行锁与数据库连接
        return syncService.resync(id, modelId, syncService.fetchForResync(id, modelId), actor);
    }

    @PostMapping
    ChannelModelSyncService.BatchResult add(
            @PathVariable String id, @Valid @RequestBody ModelBatchRequest request) {
        // 先在锁外预取上游快照，再持锁写目录：上游请求不占用渠道行锁与数据库连接
        return syncService.addModels(id, request.models(), syncService.prefetchForAdd(id, request.models()));
    }

    // 平台模型 ID 可含多个斜杠，编码进路径段会在到达应用前被拒（400）：按模型寻址一律走 model_id
    // 查询参数（required=false，缺失或空白由服务层校验后经既有异常处理转 400 ProblemDetail）。
    @PatchMapping
    ChannelResponse updateUpstreamId(
            @PathVariable String id,
            @RequestParam(value = "model_id", required = false) String modelId,
            @Valid @RequestBody ChannelModelPatchRequest request,
            jakarta.servlet.http.HttpServletRequest httpRequest) {
        syncService.updateModel(id, modelId, request.upstream_model_id(), request.capabilities(), request.windowOverrides());
        ChannelDO row = channelAdmin.find(id);
        return ChannelResponse.of(row, channelAdmin.providerLabel(row.provider()),
                icons.iconUrl(row.provider(), httpRequest),
                channelAdmin.runtimeConfig(row).baseUrl(), mapper);
    }

    @DeleteMapping
    ChannelModelSyncService.RemoveResult remove(
            @PathVariable String id,
            @RequestParam(value = "model_id", required = false) String modelId) {
        return syncService.removeModel(id, modelId);
    }
}
