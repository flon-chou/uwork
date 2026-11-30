package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.dto.ChannelPresetView;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.springframework.stereotype.Service;

/** 供应商预设摘要，不公开连接技术字段或凭证。 */
@Service
public class ChannelPresetService {

    private final ChannelAdapterService adapters;
    private final ProviderIconService icons;

    public ChannelPresetService(ChannelAdapterService adapters, ProviderIconService icons) {
        this.adapters = adapters;
        this.icons = icons;
    }

    public List<ChannelPresetView> list(HttpServletRequest request) {
        return adapters.list().stream()
                .map(adapter -> new ChannelPresetView(
                        adapter.provider(), adapter.label(), icons.iconUrl(adapter.provider(), request)))
                .toList();
    }
}
