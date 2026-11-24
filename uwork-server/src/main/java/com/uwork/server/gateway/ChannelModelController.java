package com.uwork.server.gateway;

import com.uwork.server.gateway.dto.ModelBatchRequest;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.DeleteMapping;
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

    public ChannelModelController(ChannelModelSyncService syncService) {
        this.syncService = syncService;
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

    @DeleteMapping("/{model_id}")
    ChannelModelSyncService.RemoveResult remove(
            @PathVariable String id, @PathVariable("model_id") String modelId) {
        return syncService.removeModel(id, modelId);
    }
}
