package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.adapter.model.ChannelAdapterDefinition;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.relay.manager.RetryPolicy;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import com.uwork.server.modelgateway.relay.model.Protocol;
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

/** 供应商适配器代码资产：连接、协议与重试默认值的唯一真源。 */
@Service
public class ChannelAdapterService {

    private static final ClassPathResource SEEDS =
            new ClassPathResource("db/channel_param_mapping_seeds.json");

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
                if (!Protocol.OPENAI.equals(protocol) && !Protocol.ANTHROPIC.equals(protocol)) {
                    throw new IllegalStateException("供应商适配器协议非法：" + provider);
                }
                String nativeModelsUrl = optionalText(channel, "native_models_url");
                String rerankUrl = optionalText(channel, "rerank_url");
                String decisionUrl = optionalText(channel, "decision_url");
                loaded.add(new ChannelAdapterDefinition(
                        provider,
                        requiredText(channel, "label"),
                        requiredText(channel, "base_url"),
                        protocol,
                        requiredPositiveInt(channel, "max_retries"),
                        requiredPositiveInt(channel, "timeout_ms"),
                        nativeModelsUrl,
                        rerankUrl,
                        decisionUrl));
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

    /** 渠道表 provider 列宽。 */
    public static final int PROVIDER_MAX_LENGTH = 32;

    /**
     * 供应商标识是平台模型 ID 的前缀段（「供应商标识/上游模型 ID」，ADR-028），故不得含 "/" 与空白；
     * 长度不超过渠道表列宽。预设供应商标识来自代码资产，本校验主要拦自定义渠道填写的标识。
     */
    public static void requireProviderIdentifier(String provider) {
        if (provider == null || provider.isBlank()) {
            throw new IllegalArgumentException("供应商标识必须是非空字符串");
        }
        if (provider.length() > PROVIDER_MAX_LENGTH || provider.indexOf('/') >= 0
                || provider.chars().anyMatch(Character::isWhitespace)) {
            throw new IllegalArgumentException("供应商标识须为 1–" + PROVIDER_MAX_LENGTH
                    + " 字符，且不含 \"/\" 与空白");
        }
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
                        adapter.rerankUrl(), resolveDecisionUrl(adapter.decisionUrl())))
                .orElseThrow(() -> new IllegalArgumentException("未知供应商必须提供自定义地址与协议"));
    }

    public ChannelRuntimeConfig resolve(ChannelDO channel) {
        return resolve(channel.provider(), channel.customBaseUrl(), channel.customProtocol());
    }

    public ChannelRuntimeConfig resolveCustom(String baseUrl, String protocol) {
        ChannelUpstreamRequest.validateBaseUrl(baseUrl);
        if (!Protocol.OPENAI.equals(protocol) && !Protocol.ANTHROPIC.equals(protocol)) {
            throw new IllegalArgumentException("custom_protocol 仅允许 openai/anthropic");
        }
        String normalizedBase = baseUrl;
        while (normalizedBase.endsWith("/")) {
            normalizedBase = normalizedBase.substring(0, normalizedBase.length() - 1);
        }
        return new ChannelRuntimeConfig(
                baseUrl,
                protocol,
                RetryPolicy.DEFAULT_MAX_RETRIES,
                RetryPolicy.DEFAULT_TIMEOUT_MS,
                normalizedBase + "/reranks");
    }

    /** 决策端点模板占位符（业务空间子域/地域）解析；缺失必要取值时返回 null（渠道不承载决策调用）。 */
    private static String resolveDecisionUrl(String template) {
        if (template == null || template.isBlank()) return null;
        if (!template.contains("{")) return template;
        String workspaceId = firstNonBlank(
                System.getProperty("uwork.dashscope.workspace-id"),
                System.getenv("UWORK_DASHSCOPE_WORKSPACE_ID"));
        String region = firstNonBlank(
                System.getProperty("uwork.dashscope.region"),
                System.getenv("UWORK_DASHSCOPE_REGION"));
        if (workspaceId == null || region == null) return null;
        return template
                .replace("{WorkspaceId}", workspaceId)
                .replace("{workspace_id}", workspaceId)
                .replace("{region}", region);
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) return value.trim();
        }
        return null;
    }

    private static String optionalText(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (value.isMissingNode() || value.isNull()) return null;
        if (!value.isTextual() || value.asText().isBlank()) {
            throw new IllegalArgumentException("供应商适配器字段格式无效：" + field);
        }
        return value.asText();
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
