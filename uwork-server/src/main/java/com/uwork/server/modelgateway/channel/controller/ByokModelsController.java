package com.uwork.server.modelgateway.channel.controller;

import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.channel.service.ByokProviderPresets;
import com.uwork.server.modelgateway.channel.service.ByokTargetPolicy;
import com.uwork.server.modelgateway.relay.manager.SafeUpstreamHttp;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import com.uwork.server.modelgateway.relay.model.Protocol;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionResolver;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import okhttp3.Request;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** BYOK 模型列表探测与供应商预设：登录态；探测同时承担添加模型前的校验。 */
@RestController
public class ByokModelsController {

    private static final int MAX_RESPONSE_BYTES = 1024 * 1024;
    private static final int MAX_MODELS = 1000;

    public record ProbeRequest(String base_url, String protocol, String api_key) {}
    public record ModelId(String id) {}
    public record ModelsResponse(List<ModelId> models) {}
    public record ProviderView(
            String provider, String label, String protocol, String base_url, String key_url,
            String icon_url) {}
    public record ProvidersResponse(List<ProviderView> providers) {}

    private final SessionResolver sessionAuth;
    private final ByokTargetPolicy policy;
    private final ChannelAdapterService adapters;
    private final SafeUpstreamHttp http;
    private final ByokProviderPresets presets;
    private final ProviderIconService icons;
    private final ObjectMapper mapper = new ObjectMapper();

    public ByokModelsController(SessionResolver sessionAuth, ByokTargetPolicy policy,
            ChannelAdapterService adapters, SafeUpstreamHttp http, ByokProviderPresets presets,
            ProviderIconService icons) {
        this.sessionAuth = sessionAuth;
        this.policy = policy;
        this.adapters = adapters;
        this.http = http;
        this.presets = presets;
        this.icons = icons;
    }

    @PostMapping("/api/v1/me/byok/models")
    public ModelsResponse probe(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody ProbeRequest body) {
        sessionAuth.resolve(authorization);
        if (body == null || body.base_url() == null || body.protocol() == null || body.api_key() == null) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                    "需要 base_url、protocol 与 api_key");
        }
        policy.requireAllowed(body.base_url());
        ChannelUpstreamRequest.validateApiKey(body.api_key());
        if (!Protocol.OPENAI.equals(body.protocol()) && !Protocol.ANTHROPIC.equals(body.protocol())) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                    "BYOK 协议仅允许 openai/anthropic");
        }
        ChannelRuntimeConfig config = adapters.resolveCustom(body.base_url(), body.protocol());
        Request request = ChannelUpstreamRequest.preflightRequest(
                config.baseUrl(), body.api_key(), config.protocol());
        int status;
        String text;
        try (SafeUpstreamHttp.Handle response = http.send(
                request, Duration.ofMillis(config.timeoutMs()), policy.strict())) {
            status = response.code();
            if (status < 200 || status >= 300) {
                throw upstream("上游模型列表返回 HTTP " + status, status);
            }
            byte[] bytes = response.body() == null
                    ? new byte[0] : response.body().byteStream().readNBytes(MAX_RESPONSE_BYTES + 1);
            if (bytes.length > MAX_RESPONSE_BYTES) {
                throw upstream("上游模型列表响应超过大小上限", status);
            }
            text = new String(bytes, StandardCharsets.UTF_8);
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw upstream("上游模型列表请求失败，请检查地址、协议与密钥", -1);
        }
        return new ModelsResponse(parseModelIds(text, status));
    }

    @GetMapping("/api/v1/me/byok/providers")
    public ProvidersResponse providers(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            HttpServletRequest request) {
        sessionAuth.resolve(authorization);
        List<ProviderView> providers = presets.list().stream()
                .map(preset -> new ProviderView(
                        preset.provider(), preset.label(), preset.protocol(), preset.base_url(),
                        preset.key_url(), icons.iconUrl(preset.provider(), request)))
                .toList();
        return new ProvidersResponse(providers);
    }

    static ApiException upstream(String detail, int httpStatus) {
        return new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE, detail)
                .withProperty("http_status", httpStatus);
    }

    private List<ModelId> parseModelIds(String text, int status) {
        JsonNode root;
        try {
            root = mapper.readTree(text);
        } catch (Exception e) {
            throw upstream("上游模型列表响应格式无效", status);
        }
        if (root == null || !root.path("data").isArray()) {
            throw upstream("上游模型列表响应格式无效", status);
        }
        Set<String> seen = new LinkedHashSet<>();
        for (JsonNode node : root.path("data")) {
            String id = node.path("id").asString("");
            if (!id.isBlank()) {
                seen.add(id.strip());
            }
            if (seen.size() > MAX_MODELS) {
                throw upstream("上游模型列表候选数量超过上限", status);
            }
        }
        return seen.stream().map(ModelId::new).toList();
    }
}
