package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import java.net.URI;
import java.net.http.HttpRequest;
import java.time.Duration;
import org.springframework.http.HttpStatus;

/**
 * 渠道连接校验与安全 /models 请求构造，探活与模型同步共用。
 *
 * <p>私网、回环与链路本地地址继续支持政务内网部署，不在此按 IP 段做统一拦截；
 * 生产环境的 egress ACL/网络策略是 SSRF 边界。URL 与密钥校验用于阻止格式混淆、
 * userinfo/query/fragment 凭据旁路和 HTTP 头注入，并确保变更地址必须绑定新密钥。</p>
 */
final class ChannelUpstreamRequest {

    private ChannelUpstreamRequest() {}

    static void validateBaseUrl(String baseUrl) {
        if (baseUrl == null || baseUrl.isBlank() || containsControl(baseUrl)) {
            throw parameterRejected("渠道 API 地址格式无效");
        }
        final URI uri;
        try {
            uri = URI.create(baseUrl);
        } catch (IllegalArgumentException e) {
            throw parameterRejected("渠道 API 地址格式无效");
        }
        if (!uri.isAbsolute()
                || uri.isOpaque()
                || (!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme()))
                || uri.getHost() == null
                || uri.getHost().isBlank()
                || uri.getRawUserInfo() != null
                || uri.getRawQuery() != null
                || uri.getRawFragment() != null
                || uri.getPort() == 0
                || uri.getPort() > 65535
                || (uri.getRawAuthority() != null && uri.getRawAuthority().endsWith(":"))) {
            throw parameterRejected("渠道 API 地址格式无效");
        }
    }

    static void validateApiKey(String apiKey) {
        if (apiKey == null || apiKey.isBlank() || !apiKey.equals(apiKey.strip())) {
            throw parameterRejected("渠道 API 密钥格式无效");
        }
        for (int index = 0; index < apiKey.length(); index++) {
            char value = apiKey.charAt(index);
            // Authorization 头只接受可见 ASCII 与内部空格；拒绝 CR/LF、控制字符、DEL 和非 ASCII。
            if (value < 0x20 || value > 0x7e) {
                throw parameterRejected("渠道 API 密钥格式无效");
            }
        }
    }

    static HttpRequest modelsRequest(String baseUrl, String apiKey, Duration timeout) {
        return preflightRequest(baseUrl, apiKey, ParamMapping.OPENAI, timeout);
    }

    static HttpRequest preflightRequest(
            String baseUrl, String apiKey, String protocol, Duration timeout) {
        validateBaseUrl(baseUrl);
        validateApiKey(apiKey);
        if (!ParamMapping.OPENAI.equals(protocol) && !ParamMapping.ANTHROPIC.equals(protocol)) {
            throw parameterRejected("渠道协议仅允许 openai/anthropic");
        }
        String normalizedBase = baseUrl;
        while (normalizedBase.endsWith("/")) {
            normalizedBase = normalizedBase.substring(0, normalizedBase.length() - 1);
        }
        boolean anthropic = ParamMapping.ANTHROPIC.equals(protocol);
        HttpRequest.Builder builder = HttpRequest.newBuilder()
                .uri(URI.create(normalizedBase + (anthropic ? "/v1/models" : "/models")))
                .timeout(timeout)
                .GET();
        if (anthropic) {
            builder.header("x-api-key", apiKey).header("anthropic-version", "2023-06-01");
        } else {
            builder.header("Authorization", "Bearer " + apiKey);
        }
        return builder.build();
    }

    private static boolean containsControl(String value) {
        for (int index = 0; index < value.length(); index++) {
            char current = value.charAt(index);
            if (current < 0x20 || current == 0x7f) {
                return true;
            }
        }
        return false;
    }

    private static ApiException parameterRejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }
}
