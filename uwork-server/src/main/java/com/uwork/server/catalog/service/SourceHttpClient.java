package com.uwork.server.catalog.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * 第三方来源共享 HTTP 客户端（单一机制；§3.17 安全边界）：
 * 连接/读取超时分级（5s/30s）、响应体读取上限（默认 100MB）、错误脱敏
 * （消息不含上游原始响应体与部署 base URL；上游故障映射 CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE，
 * 条目缺失映射 CAPABILITY_EXTERNAL_ITEM_NOT_FOUND）。
 *
 * <p>SSRF 防线（2026-12-02 R1/M8）：仅 http(s)；解析目标全部地址，拒绝回环/私网/链路本地/
 * 未指定/组播/运营商级 NAT/基准测试段/IPv6 ULA 等内网与云元数据面；部署白名单
 * {@code uwork.capability.sources.allowed-hosts} 显式放行（政务内网镜像）；测试经
 * {@code allow-loopback} 显式放行回环。重定向手动跟随（最多 5 跳），每一跳重新校验目标。
 * 已知边界：DNS 解析与连接之间存在 TOCTOU 窗口，JDK HttpClient 不支持连接期 IP 钉扎。
 */
@Component
public class SourceHttpClient {

    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(30);
    private static final int MAX_REDIRECTS = 5;
    private static final Set<Integer> REDIRECT_STATUS =
            Set.of(301, 302, 303, 307, 308);

    private final CapabilitySourceProperties properties;
    private final HttpClient client;

    public SourceHttpClient(CapabilitySourceProperties properties) {
        this.properties = properties;
        this.client = HttpClient.newBuilder()
                .connectTimeout(CONNECT_TIMEOUT)
                // 重定向手动跟随：每一跳先过 SSRF 策略再发起（NORMAL 无法在校验点之间插入）
                .followRedirects(HttpClient.Redirect.NEVER)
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
        HttpResponse<InputStream> response = exchange(
                url, "GET", null, "application/zip, application/octet-stream, */*",
                HttpResponse.BodyHandlers.ofInputStream());
        requireSuccess(response.statusCode());
        try (InputStream body = response.body()) {
            return readBounded(body);
        } catch (IOException e) {
            throw unavailable("外部来源响应读取失败");
        }
    }

    private String request(String url, String method, String body) {
        HttpResponse<String> response = exchange(
                url, method, body, "application/json", HttpResponse.BodyHandlers.ofString());
        requireSuccess(response.statusCode());
        if (response.body() != null && response.body().length() > properties.maxResponseBytes()) {
            throw unavailable("外部来源响应超过读取上限");
        }
        return response.body();
    }

    /** 手动跟随重定向（每跳重新 SSRF 校验；相对 Location 按当前地址解析）。 */
    private <T> HttpResponse<T> exchange(
            String url,
            String method,
            String body,
            String accept,
            HttpResponse.BodyHandler<T> handler) {
        URI target;
        try {
            target = URI.create(url);
        } catch (IllegalArgumentException e) {
            throw unavailable("外部来源地址非法");
        }
        String currentMethod = method;
        String currentBody = body;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            requireAllowed(target);
            HttpRequest.Builder builder = HttpRequest.newBuilder(target)
                    .timeout(REQUEST_TIMEOUT)
                    .header("Accept", accept);
            if (("PUT".equals(currentMethod) || "POST".equals(currentMethod))
                    && currentBody != null) {
                builder.header("Content-Type", "application/json")
                        .method(currentMethod, HttpRequest.BodyPublishers.ofString(currentBody));
            } else {
                builder.GET();
            }
            HttpResponse<T> response;
            try {
                response = client.send(builder.build(), handler);
            } catch (Exception e) {
                throw unavailable("外部来源不可达");
            }
            if (!REDIRECT_STATUS.contains(response.statusCode())) {
                return response;
            }
            Optional<String> location = response.headers().firstValue("location");
            if (location.isEmpty()) {
                return response;
            }
            closeQuietly(response.body());
            // 307/308 保留方法与请求体；301/302/303 按 GET 处理（下载链路口径）
            if (response.statusCode() != 307 && response.statusCode() != 308) {
                currentMethod = "GET";
                currentBody = null;
            }
            try {
                target = target.resolve(location.get());
            } catch (IllegalArgumentException e) {
                throw unavailable("外部来源跳转地址非法");
            }
        }
        throw unavailable("外部来源重定向次数超限");
    }

    private void requireSuccess(int status) {
        if (status == 404) {
            throw new ApiException(
                    ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND,
                    HttpStatus.NOT_FOUND,
                    "外部条目不存在");
        }
        if (status < 200 || status >= 300) {
            throw unavailable("外部来源响应状态异常");
        }
    }

    // ---- SSRF 策略 ----

    /** 目标地址准入：scheme、主机、解析地址全量校验；部署白名单显式放行。 */
    void requireAllowed(URI target) {
        String scheme = target.getScheme() == null
                ? "" : target.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) {
            throw blocked();
        }
        String host = target.getHost();
        if (host == null || host.isBlank()) {
            throw blocked();
        }
        String normalized = host.toLowerCase(Locale.ROOT);
        if (properties.allowedHosts().contains(normalized)) {
            return;
        }
        InetAddress[] addresses;
        try {
            addresses = InetAddress.getAllByName(host);
        } catch (UnknownHostException e) {
            throw unavailable("外部来源域名无法解析");
        }
        for (InetAddress address : addresses) {
            if (!allowedAddress(address)) {
                throw blocked();
            }
        }
    }

    private boolean allowedAddress(InetAddress address) {
        if (address.isLoopbackAddress()) {
            return properties.allowLoopback();
        }
        if (address.isAnyLocalAddress() || address.isLinkLocalAddress()
                || address.isSiteLocalAddress() || address.isMulticastAddress()) {
            return false;
        }
        byte[] bytes = address.getAddress();
        if (address instanceof Inet6Address) {
            if ((bytes[0] & 0xFE) == 0xFC) {  // IPv6 ULA fc00::/7
                return false;
            }
            if ((bytes[0] & 0xFF) == 0 && (bytes[1] & 0xFF) == 0
                    && (bytes[2] & 0xFF) == 0 && (bytes[3] & 0xFF) == 0
                    && (bytes[4] & 0xFF) == 0 && (bytes[5] & 0xFF) == 0
                    && (bytes[6] & 0xFF) == 0 && (bytes[7] & 0xFF) == 0
                    && (bytes[8] & 0xFF) == 0 && (bytes[9] & 0xFF) == 0
                    && (bytes[10] & 0xFF) == 0xFF && (bytes[11] & 0xFF) == 0xFF) {
                // IPv4-mapped ::ffff:a.b.c.d → 按内嵌 IPv4 判定
                try {
                    InetAddress mapped = Inet4Address.getByAddress(
                            new byte[] {bytes[12], bytes[13], bytes[14], bytes[15]});
                    return allowedAddress(mapped);
                } catch (UnknownHostException e) {
                    return false;
                }
            }
            return true;
        }
        int first = bytes[0] & 0xFF;
        int second = bytes[1] & 0xFF;
        if (first == 0) {  // 0.0.0.0/8（本网络）
            return false;
        }
        if (first == 100 && (second & 0xC0) == 64) {  // 100.64.0.0/10（CGNAT）
            return false;
        }
        if (first == 198 && (second & 0xFE) == 18) {  // 198.18.0.0/15（基准测试）
            return false;
        }
        return true;
    }

    private static ApiException blocked() {
        return unavailable("地址不被允许（内网/回环/元数据等目标已拒）");
    }

    private static void closeQuietly(Object body) {
        if (body instanceof InputStream stream) {
            try {
                stream.close();
            } catch (IOException ignored) {
                // 跳转响应体关闭失败不影响主流程
            }
        }
    }

    private byte[] readBounded(InputStream body) throws IOException {
        long max = properties.maxResponseBytes();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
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