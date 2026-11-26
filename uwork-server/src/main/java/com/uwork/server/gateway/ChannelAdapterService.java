package com.uwork.server.gateway;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 供应商适配器代码资产：连接、协议、重试默认值与参数映射的唯一真源。 */
@Service
public class ChannelAdapterService {

    private static final ClassPathResource SEEDS =
            new ClassPathResource("db/channel_param_mapping_seeds.json");
    private static final List<String> CUSTOM_OPENAI_FIELDS = List.of(
            "model", "messages", "stream", "stream_options", "temperature", "top_p", "max_tokens",
            "stop", "presence_penalty", "frequency_penalty", "user", "n", "seed", "response_format",
            "tools", "tool_choice", "logprobs", "top_logprobs", "reasoning_effort", "enable_thinking",
            "thinking_enable", "thinking_budget", "thinking_token_budget", "thinking_display", "bidirectional", "think",
            "reasoning");
    private static final List<String> CUSTOM_ANTHROPIC_FIELDS = List.of(
            "model", "messages", "system", "max_tokens", "stream", "thinking", "temperature", "top_p");

    private final List<ChannelAdapterDefinition> adapters;

    public ChannelAdapterService(ObjectMapper mapper) {
        List<ChannelAdapterDefinition> loaded = new ArrayList<>();
        Set<String> providers = new HashSet<>();
        try (InputStream input = SEEDS.getInputStream()) {
            JsonNode root = mapper.readTree(input);
            JsonNode channels = root == null ? null : root.path("channels");
            if (channels == null || !channels.isArray() || channels.isEmpty()) {
                throw new IllegalStateException("供应商适配器资源缺少 channels 数组");
            }
            for (JsonNode channel : channels) {
                String provider = requiredText(channel, "provider");
                if (!providers.add(provider)) {
                    throw new IllegalStateException("供应商适配器 provider 重复：" + provider);
                }
                String protocol = requiredText(channel, "protocol");
                ParamMapping mapping = ChannelJson.readParamMapping(channel.path("param_mapping"), mapper)
                        .withDefaults();
                if (!protocol.equals(mapping.protocol())) {
                    throw new IllegalStateException("供应商适配器协议不一致：" + provider);
                }
                loaded.add(new ChannelAdapterDefinition(
                        provider,
                        requiredText(channel, "label"),
                        requiredText(channel, "base_url"),
                        protocol,
                        requiredPositiveInt(channel, "max_retries"),
                        requiredPositiveInt(channel, "timeout_ms"),
                        mapping,
                        requiredText(channel, "thinking")));
            }
        } catch (IOException | RuntimeException e) {
            throw new IllegalStateException("供应商适配器资源加载失败", e);
        }
        adapters = List.copyOf(loaded);
    }

    public List<ChannelAdapterDefinition> list() {
        return adapters;
    }

    public Optional<ChannelAdapterDefinition> find(String provider) {
        return adapters.stream().filter(adapter -> adapter.provider().equals(provider)).findFirst();
    }

    public ChannelRuntimeConfig resolve(
            String provider, String customBaseUrl, String customProtocol) {
        if (customBaseUrl != null || customProtocol != null) {
            if (customBaseUrl == null || customProtocol == null) {
                throw new IllegalArgumentException("自定义渠道必须同时提供地址与协议");
            }
            return resolveCustom(customBaseUrl, customProtocol);
        }
        return find(provider)
                .map(adapter -> new ChannelRuntimeConfig(
                        adapter.baseUrl(), adapter.protocol(), adapter.maxRetries(), adapter.timeoutMs(),
                        adapter.paramMapping()))
                .orElseThrow(() -> new IllegalArgumentException("未知供应商必须提供自定义地址与协议"));
    }

    public ChannelRuntimeConfig resolve(ChannelRepository.ChannelRow channel) {
        return resolve(channel.provider(), channel.customBaseUrl(), channel.customProtocol());
    }

    public ChannelRuntimeConfig resolveCustom(String baseUrl, String protocol) {
        ChannelUpstreamRequest.validateBaseUrl(baseUrl);
        if (!ParamMapping.OPENAI.equals(protocol) && !ParamMapping.ANTHROPIC.equals(protocol)) {
            throw new IllegalArgumentException("custom_protocol 仅允许 openai/anthropic");
        }
        List<String> fields = ParamMapping.ANTHROPIC.equals(protocol)
                ? CUSTOM_ANTHROPIC_FIELDS
                : CUSTOM_OPENAI_FIELDS;
        return new ChannelRuntimeConfig(
                baseUrl,
                protocol,
                RetryPolicy.DEFAULT_MAX_RETRIES,
                RetryPolicy.DEFAULT_TIMEOUT_MS,
                new ParamMapping(fields, null, protocol));
    }

    private static String requiredText(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (!value.isTextual() || value.asText().isBlank()) {
            throw new IllegalArgumentException("供应商适配器缺少非空字段：" + field);
        }
        return value.asText();
    }

    private static int requiredPositiveInt(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (!value.isInt() || value.intValue() <= 0) {
            throw new IllegalArgumentException("供应商适配器字段必须为正整数：" + field);
        }
        return value.intValue();
    }
}
