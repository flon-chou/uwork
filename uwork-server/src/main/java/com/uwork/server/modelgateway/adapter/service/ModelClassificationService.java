package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.commerce.model.ModelClassification;
import com.uwork.server.commerce.model.ModelClassificationPort;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService;
import java.util.List;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 模型类型与计价形态派生：有效能力标签取渠道目录运营覆盖优先、其次上游同步快照。 */
@Service
public class ModelClassificationService implements ModelClassificationPort {

    private final ObjectMapper mapper;
    private final ChannelRepository channels;
    private final ModelSyncRepository snapshots;

    public ModelClassificationService(
            ObjectMapper mapper, ChannelRepository channels, ModelSyncRepository snapshots) {
        this.mapper = mapper;
        this.channels = channels;
        this.snapshots = snapshots;
    }

    @Override
    public ModelClassification classify(String modelId) {
        CatalogEntry entry = entryOf(modelId);
        JsonNode source = snapshots.find(modelId).orElse(null);
        List<String> capabilities = ModelSyncSnapshotService.effectiveCapabilities(entry, source);
        return ModelClassification.classify(capabilities);
    }

    private CatalogEntry entryOf(String modelId) {
        for (ChannelDO channel : channels.list()) {
            for (CatalogEntry entry : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
                if (modelId.equals(entry.modelId())) {
                    return entry;
                }
            }
        }
        return null;
    }
}
