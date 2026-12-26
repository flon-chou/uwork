package com.uwork.server.modelgateway.relay.model;

import com.uwork.server.modelgateway.relay.manager.SafeDns;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.net.URI;
import okhttp3.Request;
import okhttp3.RequestBody;
import org.springframework.http.HttpStatus;

/**
 * 渠道连接校验与安全 /models 请求构造，探活与模型同步共用。
 *
 * <p>允许政务私网与本地回环部署；拒绝链路本地、云元数据、IPv4/IPv6 别名及转换地址。
 * DNS 校验后由 HTTP 客户端直连同一地址列表，避免 rebinding；重定向与代理均关闭，
 * 生产 SSRF 边界继续由 egress ACL/网络策略共同保证。</p>
 */
public final class ChannelUpstreamRequest {

    private ChannelUpstreamRequest() {}

    public static void validateBaseUrl(String baseUrl) {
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
        SafeDns.validateLiteral(uri.getHost());
    }

    public static void validateApiKey(String apiKey) {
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

    public static Request modelsRequest(String baseUrl, String apiKey) {
        return preflightRequest(baseUrl, apiKey, Protocol.OPENAI);
    }

    public static Request preflightRequest(String baseUrl, String apiKey, String protocol) {
        validateBaseUrl(baseUrl);
        validateApiKey(apiKey);
        if (!Protocol.OPENAI.equals(protocol) && !Protocol.ANTHROPIC.equals(protocol)) {
            throw parameterRejected("渠道协议仅允许 openai/anthropic");
        }
        String normalizedBase = baseUrl;
        while (normalizedBase.endsWith("/")) {
            normalizedBase = normalizedBase.substring(0, normalizedBase.length() - 1);
        }
        boolean anthropic = Protocol.ANTHROPIC.equals(protocol);
        Request.Builder builder = new Request.Builder()
                .url(normalizedBase + (anthropic ? "/v1/models" : "/models"))
                .get();
        if (anthropic) {
            builder.header("x-api-key", apiKey).header("anthropic-version", "2023-06-01");
        } else {
            builder.header("Authorization", "Bearer " + apiKey);
        }
        return builder.build();
    }

    public static Request chatRequest(
            String baseUrl, String apiKey, byte[] body, boolean stream, String protocol) {
        validateBaseUrl(baseUrl);
        validateApiKey(apiKey);
        if (!Protocol.OPENAI.equals(protocol) && !Protocol.ANTHROPIC.equals(protocol)) {
            throw parameterRejected("渠道协议仅允许 openai/anthropic");
        }
        String normalizedBase = baseUrl;
        while (normalizedBase.endsWith("/")) {
            normalizedBase = normalizedBase.substring(0, normalizedBase.length() - 1);
        }
        boolean anthropic = Protocol.ANTHROPIC.equals(protocol);
        Request.Builder builder = new Request.Builder()
                .url(normalizedBase + (anthropic ? "/v1/messages" : "/chat/completions"))
                .post(RequestBody.create(body))
                .header("Content-Type", "application/json");
        if (anthropic) {
            builder.header("x-api-key", apiKey).header("anthropic-version", "2023-06-01");
        } else {
            builder.header("Authorization", "Bearer " + apiKey);
        }
        if (stream) {
            builder.header("Accept", "text/event-stream");
            // 流式中继不协商压缩（对齐 AgentCore 出口 JDK HttpClient 不发 Accept-Encoding）：
            // OkHttp 默认自动加 Accept-Encoding: gzip 并透明解压，上游压缩 SSE 时 zlib 按块缓冲，
            // token 流会被打成数秒一块的大突发；显式 identity 让上游逐帧下发、中继逐帧转出。
            // 仅流式请求使用：非流式响应保持 OkHttp 透明 gzip 解压兜底（大向量/长回复不退化）。
            builder.header("Accept-Encoding", "identity");
        }
        return builder.build();
    }

    /** 统一嵌入出口上游请求（§6.5.6）：仅 openai 协议，POST {base_url}/embeddings，Bearer 鉴权。 */
    public static Request embeddingsRequest(String baseUrl, String apiKey, byte[] body) {
        validateBaseUrl(baseUrl);
        validateApiKey(apiKey);
        String normalizedBase = baseUrl;
        while (normalizedBase.endsWith("/")) {
            normalizedBase = normalizedBase.substring(0, normalizedBase.length() - 1);
        }
        return new Request.Builder()
                .url(normalizedBase + "/embeddings")
                .post(RequestBody.create(body))
                .header("Content-Type", "application/json")
                .header("Authorization", "Bearer " + apiKey)
                .build();
    }

    /** 统一重排出口上游请求（§6.5.7）：目标地址由适配器解析（DashScope 原生端点或自定义 {custom_base_url}/reranks）。 */
    public static Request rerankRequest(String rerankUrl, String apiKey, byte[] body) {
        if (rerankUrl == null || rerankUrl.isBlank()) {
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "渠道未配置重排调用地址");
        }
        validateBaseUrl(rerankUrl);
        validateApiKey(apiKey);
        return new Request.Builder()
                .url(rerankUrl)
                .post(RequestBody.create(body))
                .header("Content-Type", "application/json")
                .header("Authorization", "Bearer " + apiKey)
                .build();
    }

    /** 统一决策出口上游请求（§6.5.8）：POST 完整决策端点（业务空间域名不拼接路径），Bearer 鉴权。 */
    public static Request decisionRequest(String decisionUrl, String apiKey, byte[] body) {
        if (decisionUrl == null || decisionUrl.isBlank()) {
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "渠道未配置决策调用地址");
        }
        validateBaseUrl(decisionUrl);
        validateApiKey(apiKey);
        return new Request.Builder()
                .url(decisionUrl)
                .post(RequestBody.create(body))
                .header("Content-Type", "application/json")
                .header("Authorization", "Bearer " + apiKey)
                .build();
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
