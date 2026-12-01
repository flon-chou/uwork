package com.uwork.server.catalog.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * 第三方来源共享 HTTP 客户端（单一机制；§3.17 安全边界）：
 * 连接/读取超时分级（5s/30s）、响应体读取上限（默认 100MB）、错误脱敏
 * （消息不含上游原始响应体与部署 base URL；上游故障映射 CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE，
 * 条目缺失映射 CAPABILITY_EXTERNAL_ITEM_NOT_FOUND）。
 */
@Component
public class SourceHttpClient {

    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(30);

    private final CapabilitySourceProperties properties;
    private final HttpClient client;

    public SourceHttpClient(CapabilitySourceProperties properties) {
        this.properties = properties;
        this.client = HttpClient.newBuilder()
                .connectTimeout(CONNECT_TIMEOUT)
                // 真实上游下载经 302 跳转至归档 CDN（SkillHub /api/v1/download 实测），
                // NORMAL 仅跟随 http(s) 跳转且禁 https→http 降级；base URL 仍只由部署注入
                .followRedirects(HttpClient.Redirect.NORMAL)
                .build();
    }

    /** GET 文本响应（上限内读取；非 2xx/超限/IO 错误均脱敏映射 ApiException）。 */
    public String getText(String url) {
        return request(url, "GET", null);
    }

    /** PUT JSON 请求体（魔搭 MCP 广场搜索契约；响应与错误映射同 getText 口径）。 */
    public String putText(String url, String jsonBody) {
        return request(url, "PUT", jsonBody);
    }

    /** GET 二进制响应（上限内分块读取）。 */
    public byte[] getBytes(String url) {
        HttpResponse<InputStream> response;
        try {
            response = client.send(
                    HttpRequest.newBuilder(URI.create(url))
                            .timeout(REQUEST_TIMEOUT)
                            .header("Accept", "application/zip, application/octet-stream, */*")
                            .GET()
                            .build(),
                    HttpResponse.BodyHandlers.ofInputStream());
        } catch (Exception e) {
            throw unavailable("外部来源不可达");
        }
        if (response.statusCode() == 404) {
            throw new ApiException(
                    ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND,
                    HttpStatus.NOT_FOUND,
                    "外部条目不存在");
        }
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw unavailable("外部来源响应状态异常");
        }
        try (InputStream body = response.body()) {
            return readBounded(body);
        } catch (IOException e) {
            throw unavailable("外部来源响应读取失败");
        }
    }

    private String request(String url, String method, String body) {
        HttpResponse<String> response;
        try {
            var builder = HttpRequest.newBuilder(URI.create(url))
                    .timeout(REQUEST_TIMEOUT)
                    .header("Accept", "application/json");
            if (("POST".equals(method) || "PUT".equals(method)) && body != null) {
                builder = builder.header("Content-Type", "application/json")
                        .method(method, HttpRequest.BodyPublishers.ofString(body));
            } else {
                builder = builder.GET();
            }
            response = client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
        } catch (Exception e) {
            throw unavailable("外部来源不可达");
        }
        if (response.statusCode() == 404) {
            throw new ApiException(
                    ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND,
                    HttpStatus.NOT_FOUND,
                    "外部条目不存在");
        }
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw unavailable("外部来源响应状态异常");
        }
        if (response.body() != null && response.body().length() > properties.maxResponseBytes()) {
            throw unavailable("外部来源响应超过读取上限");
        }
        return response.body();
    }

    private byte[] readBounded(InputStream body) throws IOException {
        long max = properties.maxResponseBytes();
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] chunk = new byte[64 * 1024];
        long total = 0;
        int read;
        while ((read = body.read(chunk)) > 0) {
            total += read;
            if (total > max) {
                throw unavailable("外部来源响应超过读取上限");
            }
            out.write(chunk, 0, read);
        }
        return out.toByteArray();
    }

    private static ApiException unavailable(String reason) {
        return new ApiException(
                ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE,
                HttpStatus.BAD_GATEWAY,
                "第三方来源不可用：" + reason);
    }
}
