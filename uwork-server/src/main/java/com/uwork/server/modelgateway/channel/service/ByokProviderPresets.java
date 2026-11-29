package com.uwork.server.modelgateway.channel.service;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** BYOK 供应商预设：代码资产，启动时加载校验。 */
@Component
public class ByokProviderPresets {

    public record Preset(
            String provider, String label, String protocol, String base_url, String key_url) {}

    private final List<Preset> presets;

    public ByokProviderPresets(ObjectMapper mapper) {
        try (InputStream input = new ClassPathResource("db/byok_provider_presets.json").getInputStream()) {
            JsonNode root = mapper.readTree(input);
            List<Preset> loaded = new ArrayList<>();
            Set<String> seen = new HashSet<>();
            for (JsonNode node : root.path("providers")) {
                String provider = node.path("provider").asString("");
                if (provider.isBlank() || !seen.add(provider)) {
                    throw new IllegalStateException("BYOK 供应商预设标识缺失或重复：" + provider);
                }
                loaded.add(new Preset(
                        provider,
                        node.path("label").asString(provider),
                        node.path("protocol").asString("openai"),
                        node.path("base_url").asString(""),
                        node.path("key_url").asString("")));
            }
            presets = List.copyOf(loaded);
        } catch (IOException | RuntimeException e) {
            throw new IllegalStateException("BYOK 供应商预设资源加载失败", e);
        }
    }

    public List<Preset> list() {
        return presets;
    }
}
