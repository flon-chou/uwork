package com.uwork.server.gateway;

import com.uwork.server.gateway.dto.ChannelPresetView;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 供应商预设生产加载：channel_param_mapping_seeds.json 是唯一预设资源。
 * 仅返回白名单字段，不读取、不返回凭证，也不创建渠道。
 */
@Service
public class ChannelPresetService {

    private static final ClassPathResource SEEDS =
            new ClassPathResource("db/channel_param_mapping_seeds.json");

    private final List<ChannelPresetView> presets;

    public ChannelPresetService(ObjectMapper mapper) {
        List<ChannelPresetView> loaded = new ArrayList<>();
        Set<String> providers = new HashSet<>();
        try (InputStream input = SEEDS.getInputStream()) {
            JsonNode root = mapper.readTree(input);
            JsonNode channels = root == null ? null : root.path("channels");
            if (channels == null || !channels.isArray() || channels.isEmpty()) {
                throw new IllegalStateException("供应商预设资源缺少 channels 数组");
            }
            for (JsonNode channel : channels) {
                String provider = requiredText(channel, "provider");
                if (!providers.add(provider)) {
                    throw new IllegalStateException("供应商预设 provider 重复：" + provider);
                }
                ParamMapping mapping = ChannelJson.readParamMapping(channel.path("param_mapping"), mapper);
                loaded.add(new ChannelPresetView(
                        provider,
                        requiredText(channel, "label"),
                        requiredText(channel, "base_url"),
                        mapping,
                        requiredText(channel, "thinking")));
            }
        } catch (IOException | RuntimeException e) {
            throw new IllegalStateException("供应商预设资源加载失败", e);
        }
        presets = List.copyOf(loaded);
    }

    public List<ChannelPresetView> list() {
        return presets;
    }

    private static String requiredText(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (!value.isTextual() || value.asText().isBlank()) {
            throw new IllegalArgumentException("供应商预设缺少非空字段：" + field);
        }
        return value.asText();
    }
}
