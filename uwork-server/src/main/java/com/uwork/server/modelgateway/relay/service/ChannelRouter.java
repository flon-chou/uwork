package com.uwork.server.modelgateway.relay.service;

import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.adapter.service.ChannelJson;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.channel.service.ChannelAdminService;
import com.uwork.server.modelgateway.channel.service.ChannelHealth;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.common.ClockHolder;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/**
 * 单请求候选快照：启用、协议一致、供应商成本价生效，等权随机一次；
 * 随后按渠道健康度排序（健康在前、冷却在后，组内保持洗牌序，软件设计 §6.5.5）。
 * 排序在此完成而不是在尝试环里：准入记录的首渠道、上游 ID 与成本必须等于实际首次发送（§6.5.5）。
 */
@Component
public class ChannelRouter {

    public record Candidate(ChannelDO channel, String upstreamModelId) {}

    private final ChannelAdminService channelAdmin;
    private final PriceModelQueryService prices;
    private final ClockHolder clock;
    private final ObjectMapper mapper;
    private final ChannelHealth health;

    public ChannelRouter(
            ChannelAdminService channelAdmin,
            PriceModelQueryService prices,
            ClockHolder clock,
            ObjectMapper mapper,
            ChannelHealth health) {
        this.channelAdmin = channelAdmin;
        this.prices = prices;
        this.clock = clock;
        this.mapper = mapper;
        this.health = health;
    }

    public List<Candidate> route(String modelId, String requiredProtocol) {
        Instant now = clock.now();
        boolean priceEffective = prices.effectiveAt(modelId, now)
                .filter(effective -> effective.platformPrice().billingProfile()
                                != com.uwork.server.common.BillingProfile.UNKNOWN
                        && effective.platformPrice().billingProfile() == effective.providerPrice().billingProfile()
                        && PriceModelCalculator.isComplete(effective.providerPrice(),
                                effective.platformPrice().billingProfile()))
                .isPresent();
        if (!priceEffective) {
            throw new ApiException(
                    ApiError.GATEWAY_CHANNEL_UNAVAILABLE,
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "模型没有协议一致且原价生效的启用渠道：" + modelId);
        }
        List<Candidate> candidates = new ArrayList<>();
        for (ChannelDO channel : channelAdmin.listActive()) {
            ChannelRuntimeConfig config = channelAdmin.runtimeConfig(channel);
            if (!config.protocol().equals(requiredProtocol)) {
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
                    "模型没有协议一致且原价生效的启用渠道：" + modelId);
        }
        Collections.shuffle(candidates);
        return List.copyOf(health.order(candidates, c -> c.channel().id(), Candidate::upstreamModelId));
    }
}
