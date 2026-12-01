package com.uwork.server.modelgateway.channel.dto;

import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import java.time.Instant;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 渠道卡片与编辑抽屉视图，密钥只回已配置状态；base_url 为适配器或自定义配置解析后的生效地址。 */
public record ChannelResponse(
        String id,
        String name,
        String provider,
        String provider_label,
        String icon_url,
        String base_url,
        String status,
        boolean api_key_configured,
        int model_count,
        String custom_base_url,
        String custom_protocol,
        JsonNode model_catalog,
        Instant last_probe_at,
        Boolean last_probe_ok,
        Integer last_probe_http_status,
        Integer last_probe_latency_ms,
        Instant updated_at) {

    public static ChannelResponse of(
            ChannelDO row, String providerLabel, String iconUrl, String baseUrl, ObjectMapper mapper) {
        JsonNode catalog;
        try {
            catalog = mapper.readTree(row.modelCatalogJson());
        } catch (Exception e) {
            catalog = mapper.createArrayNode();
        }
        return new ChannelResponse(
                row.id(),
                row.name(),
                row.provider(),
                providerLabel,
                iconUrl,
                baseUrl,
                row.status(),
                row.apiKeyCipher() != null && row.apiKeyCipher().length > 0,
                catalog.size(),
                row.customBaseUrl(),
                row.customProtocol(),
                catalog,
                row.lastProbeAt() == null ? null : row.lastProbeAt().toInstant(),
                row.lastProbeOk(),
                row.lastProbeHttpStatus(),
                row.lastProbeLatencyMs(),
                row.updatedAt() == null ? null : row.updatedAt().toInstant());
    }
}
