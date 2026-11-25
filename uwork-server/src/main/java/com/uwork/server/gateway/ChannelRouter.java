package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.pricing.PriceRepository;
import com.uwork.server.shared.ClockHolder;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/** 单请求候选快照：启用、协议一致、供应商成本价生效，等权随机一次。 */
@Component
public class ChannelRouter {

    public record Candidate(ChannelRepository.ChannelRow channel, String upstreamModelId) {}

    private final ChannelAdminService channelAdmin;
    private final PriceRepository prices;
    private final ClockHolder clock;
    private final ObjectMapper mapper;

    public ChannelRouter(
            ChannelAdminService channelAdmin,
            PriceRepository prices,
            ClockHolder clock,
            ObjectMapper mapper) {
        this.channelAdmin = channelAdmin;
        this.prices = prices;
        this.clock = clock;
        this.mapper = mapper;
    }

    public List<Candidate> route(String modelId, String requiredProtocol) {
        Instant now = clock.now();
        List<Candidate> candidates = new ArrayList<>();
        for (ChannelRepository.ChannelRow channel : channelAdmin.listActive()) {
            ChannelRuntimeConfig config = channelAdmin.runtimeConfig(channel);
            if (!config.protocol().equals(requiredProtocol)) {
                continue;
            }
            if (prices.findEffectiveProvider(channel.provider(), modelId, now).isEmpty()) {
                continue;
            }
            for (CatalogEntry entry : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
                if (modelId.equals(entry.modelId())) {
                    candidates.add(new Candidate(channel, entry.upstreamModelId()));
                }
            }
        }
        if (candidates.isEmpty()) {
            throw new ApiException(
                    ApiError.GATEWAY_CHANNEL_UNAVAILABLE,
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "模型没有协议一致且成本价生效的启用渠道：" + modelId);
        }
        Collections.shuffle(candidates);
        return List.copyOf(candidates);
    }
}
