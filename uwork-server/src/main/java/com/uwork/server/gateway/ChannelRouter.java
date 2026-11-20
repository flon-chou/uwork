package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.gateway.ChannelJson.CatalogEntry;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/**
 * 渠道路由（§6.5.1 模型路由）：优先级→权重→启用状态生成同模型候选序；
 * 严格模型身份（P-3）＝候选非空否则 GATEWAY_MODEL_NOT_FOUND。
 */
@Component
public class ChannelRouter {

    public record Candidate(ChannelRepository.ChannelRow channel, String upstreamModelId) {}

    private final ChannelAdminService channelAdmin;
    private final ObjectMapper mapper;

    public ChannelRouter(ChannelAdminService channelAdmin, ObjectMapper mapper) {
        this.channelAdmin = channelAdmin;
        this.mapper = mapper;
    }

    public List<Candidate> route(String modelId) {
        List<Candidate> candidates = new ArrayList<>();
        for (ChannelRepository.ChannelRow channel : channelAdmin.listActive()) {
            for (CatalogEntry entry : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
                if (entry.modelId().equals(modelId)) {
                    candidates.add(new Candidate(channel, entry.upstreamModelId()));
                }
            }
        }
        if (candidates.isEmpty()) {
            throw new ApiException(
                    ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND, "模型不在平台目录：" + modelId);
        }
        candidates.sort(Comparator.comparingInt((Candidate c) -> c.channel().priority())
                .reversed()
                .thenComparing(Comparator.comparingInt((Candidate c) -> c.channel().weight()).reversed())
                .thenComparing(c -> c.channel().id()));
        return candidates;
    }
}
