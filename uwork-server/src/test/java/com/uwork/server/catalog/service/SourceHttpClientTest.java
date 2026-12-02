package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.URI;
import java.util.List;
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
        // R1/M8：跳转到内网/元数据面 → 第二跳被 SSRF 策略拒绝
        server.createContext("/redirect-internal", exchange -> {
            exchange.getResponseHeaders().set("Location", "http://10.1.2.3/latest/meta-data/");
            exchange.sendResponseHeaders(302, -1);
        });
        // SEC2/M1：跳转到域名，其解析结果（rebinding 桩）指向元数据面 → 第二跳拒绝
        server.createContext("/redirect-metadata", exchange -> {
            exchange.getResponseHeaders().set("Location", "http://metadata.example/latest/");
            exchange.sendResponseHeaders(302, -1);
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
                new CapabilitySourceProperties(base, base, base, base, 1024, "", true);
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

    // ---- R1/M8：SSRF 策略 ----

    @Test
    void rejectsInternalLoopbackLinkLocalAndNonHttpTargets() {
        CapabilitySourceProperties strict = new CapabilitySourceProperties(
                base, base, base, base, 1024, "", false);
        SourceHttpClient guarded = new SourceHttpClient(strict);
        String[] denied = {
            "http://169.254.169.254/latest/meta-data/",
            "http://10.1.2.3/x",
            "http://192.168.1.10/x",
            "http://172.16.0.1/x",
            "http://100.64.1.1/x",
            "http://127.0.0.1:" + server.getAddress().getPort() + "/echo",
            "http://[::1]/x",
            "file:///etc/passwd",
            "ftp://example.com/x",
        };
        for (String target : denied) {
            assertThatThrownBy(() -> guarded.getText(target))
                    .as(target)
                    .isInstanceOfSatisfying(ApiException.class, e -> {
                        assertThat(e.code())
                                .isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE);
                        assertThat(e.getMessage()).contains("地址不被允许");
                    });
        }
    }

    @Test
    void rejectsRedirectHopToInternalAddress() {
        CapabilitySourceProperties loopback = new CapabilitySourceProperties(
                base, base, base, base, 1024, "", true);
        SourceHttpClient guarded = new SourceHttpClient(loopback);
        assertThatThrownBy(() -> guarded.getText(base + "/redirect-internal"))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code())
                            .isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE);
                    assertThat(e.getMessage()).contains("地址不被允许");
                });
    }

    @Test
    void deploymentAllowlistBypassesInternalAddressBlock() {
        CapabilitySourceProperties allowed = new CapabilitySourceProperties(
                base, base, base, base, 1024, "10.1.2.3,internal.example", false);
        SourceHttpClient guarded = new SourceHttpClient(allowed);
        // 白名单主机跳过解析 IP 判定（政务内网镜像显式放行；不发起真实连接）
        guarded.requireAllowed(URI.create("http://10.1.2.3/x"));
        guarded.requireAllowed(URI.create("http://internal.example/x"));
        assertThatThrownBy(() -> guarded.requireAllowed(URI.create("http://10.1.2.4/x")))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.getMessage()).contains("地址不被允许"));
    }

    // ---- SEC2/M1：连接期 DNS 钉扎与 rebinding 负例 ----

    @Test
    void pinnedDnsConnectsToResolvedAddressWithoutReResolution() throws Exception {
        java.util.concurrent.atomic.AtomicInteger lookups = new java.util.concurrent.atomic.AtomicInteger();
        CapabilitySourceProperties loopback = new CapabilitySourceProperties(
                base, base, base, base, 1024, "", true);
        SourceHttpClient pinned = new SourceHttpClient(loopback, hostname -> {
            lookups.incrementAndGet();
            // 该域名在系统 DNS 中不存在：只有钉扎解析结果（回环测试服务）才能连通
            return List.of(InetAddress.getByName("127.0.0.1"));
        });
        String body = pinned.getText("http://pinned.example:" + server.getAddress().getPort() + "/echo");
        assertThat(body).contains("ok");
        // 单次请求仅解析一次；连接直接使用该结果（无二次解析窗口）
        assertThat(lookups.get()).isEqualTo(1);
    }

    @Test
    void rebindingToMetadataOnRedirectRejected() {
        CapabilitySourceProperties loopback = new CapabilitySourceProperties(
                base, base, base, base, 1024, "", true);
        SourceHttpClient guarded = new SourceHttpClient(loopback, hostname -> {
            if ("metadata.example".equals(hostname)) {
                return List.of(InetAddress.getByName("169.254.169.254"));
            }
            return List.of(InetAddress.getByName("127.0.0.1"));
        });
        // 首跳解析（回环）→ 302 → 次跳解析（元数据）在连接期被 DNS 策略拒绝
        assertThatThrownBy(() -> guarded.getText(
                "http://rebind.example:" + server.getAddress().getPort() + "/redirect-metadata"))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE);
                    assertThat(e.getMessage()).contains("外部来源不可达");
                });
    }

    @Test
    void privateAddressFromResolverRejectedAtConnectTime() {
        CapabilitySourceProperties strict = new CapabilitySourceProperties(
                base, base, base, base, 1024, "", false);
        SourceHttpClient guarded = new SourceHttpClient(strict, hostname -> List.of(
                InetAddress.getByName("10.1.2.3")));
        assertThatThrownBy(() -> guarded.getText("http://rebind.internal/x"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE));
    }
}
