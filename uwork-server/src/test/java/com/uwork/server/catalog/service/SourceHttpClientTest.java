package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * 来源 HTTP 客户端单测（本地 HttpServer 模拟上游，不调用真实外部服务）：
 * PUT 携带 JSON 请求体透传；404 映射条目不存在；其余非 2xx 与响应超限映射来源不可用且消息脱敏。
 */
class SourceHttpClientTest {

    private HttpServer server;
    private String base;
    private final AtomicReference<String> lastMethod = new AtomicReference<>("");
    private final AtomicReference<String> lastBody = new AtomicReference<>("");

    private SourceHttpClient client;

    @BeforeEach
    void setUp() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        int port = server.getAddress().getPort();
        base = "http://127.0.0.1:" + port;
        server.createContext("/echo", exchange -> {
            lastMethod.set(exchange.getRequestMethod());
            lastBody.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] body = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(body);
            }
        });
        server.createContext("/missing", exchange -> exchange.sendResponseHeaders(404, -1));
        server.createContext("/boom", exchange -> exchange.sendResponseHeaders(500, -1));
        // SkillHub 下载真实链路：302 跳转至 CDN 归档地址
        server.createContext("/redirect", exchange -> {
            exchange.getResponseHeaders().set("Location", base + "/redirect-target");
            exchange.sendResponseHeaders(302, -1);
        });
        server.createContext("/redirect-target", exchange -> {
            byte[] body = "PK-redirected".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(body);
            }
        });
        server.createContext("/big", exchange -> {
            byte[] body = new byte[2048];
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(body);
            }
        });
        server.start();
        CapabilitySourceProperties properties =
                new CapabilitySourceProperties(base, base, base, base, 1024);
        client = new SourceHttpClient(properties);
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    @Test
    void putTextSendsJsonBodyAndReturnsResponse() {
        String text = client.putText(base + "/echo", "{\"Query\":\"魔搭\"}");
        assertThat(text).isEqualTo("{\"ok\":true}");
        assertThat(lastMethod.get()).isEqualTo("PUT");
        assertThat(lastBody.get()).isEqualTo("{\"Query\":\"魔搭\"}");
    }

    @Test
    void putNotFoundMapsToItemNotFound() {
        assertThatThrownBy(() -> client.putText(base + "/missing", "{}"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND));
    }

    @Test
    void putServerErrorMapsToSanitizedUnavailable() {
        assertThatThrownBy(() -> client.putText(base + "/boom", "{}"))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE);
                    // 脱敏：消息不回显上游状态与部署 base URL
                    assertThat(e.getMessage()).doesNotContain("500").doesNotContain(base);
                });
    }

    @Test
    void putOverLimitRejected() {
        assertThatThrownBy(() -> client.putText(base + "/big", "{}"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE));
    }

    @Test
    void getBytesFollowsUpstreamRedirect() {
        // 上游下载 302 跳 CDN：跟随重定向取回归档字节（禁 https→http 降级由 Redirect.NORMAL 保证）
        byte[] bytes = client.getBytes(base + "/redirect");
        assertThat(new String(bytes, StandardCharsets.UTF_8)).isEqualTo("PK-redirected");
    }
}