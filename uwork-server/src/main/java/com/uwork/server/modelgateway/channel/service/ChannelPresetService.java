package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.channel.dto.ChannelPresetView;
import java.util.List;
import org.springframework.stereotype.Service;

/** 供应商预设摘要，不公开连接技术字段或凭证。 */
@Service
public class ChannelPresetService {

    private final ChannelAdapterService adapters;

    public ChannelPresetService(ChannelAdapterService adapters) {
        this.adapters = adapters;
    }

    public List<ChannelPresetView> list() {
        return adapters.list().stream()
                .map(adapter -> new ChannelPresetView(adapter.provider(), adapter.label()))
                .toList();
    }
}
