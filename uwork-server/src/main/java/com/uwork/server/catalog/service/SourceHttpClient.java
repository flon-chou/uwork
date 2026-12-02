package com.uwork.server.catalog.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.SocketAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import okhttp3.Dns;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * 第三方来源共享 HTTP 客户端（单一机制；§3.17 安全边界）：
 * 连接/读取超时分级（5s/30s）、响应体读取上限（默认 100MB）、错误脱敏
 * （消息不含上游原始响应体与部署 base URL；上游故障映射 CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE，
 * 条目缺失映射 CAPABILITY_EXTERNAL_ITEM_NOT_FOUND）。
 *
 * <p>SSRF 防线（2026-12-02 R1/M8＋SEC2/M1）：仅 http(s)；**连接期 DNS 钉扎**——自定义
 * {@link Dns} 在解析时校验并返回被钉地址，OkHttp 直接连接该地址（不再二次解析，消除
 * rebinding TOCTOU）；TLS 的 Host/SNI 仍取自 URL 主机名。拒绝回环/私网/链路本地/
 * 未指定/组播/运营商级 NAT/基准测试段/IPv6 ULA 等内网与云元数据面；部署白名单
 * {@code uwork.capability.sources.allowed-hosts} 显式放行（政务内网镜像）；测试经
 * {@code allow-loopback} 显式放行回环。重定向手动跟随（最多 5 跳），每一跳重新经同一
 * Dns 校验解析。禁用系统代理（NO_PROXY）。
 */
@Component
public class SourceHttpClient {

    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(30);
    private static final int MAX_REDIRECTS = 5;
    private static final Set<Integer> REDIRECT_STATUS =
            Set.of(301, 302, 303, 307, 308);

    private final CapabilitySourceProperties properties;
    private final OkHttpClient client;

    @org.springframework.beans.factory.annotation.Autowired
    public SourceHttpClient(CapabilitySourceProperties properties) {
        this(properties, hostname -> Arrays.asList(InetAddress.getAllByName(hostname)));
    }

    /** 测试注入解析器（验证钉扎与 rebinding 负例；生产用系统解析）。 */
    SourceHttpClient(CapabilitySourceProperties properties, Lookup lookup) {
        this.properties = properties;
        this.client = new OkHttpClient.Builder()
                .dns(new SourceDns(properties, lookup))
                // 重定向手动跟随：每一跳先过 SSRF 策略再发起
                .followRedirects(false)
                .followSslRedirects(false)
                .proxySelector(new ProxySelector() {
                    @Override
                    public List<Proxy> select(URI uri) {
                        return List.of(Proxy.NO_PROXY);
                    }

                    @Override
                    public void connectFailed(URI uri, SocketAddress address, IOException failure) {
                    }
                })
                .connectTimeout(CONNECT_TIMEOUT)
                .readTimeout(REQUEST_TIMEOUT)
                .writeTimeout(REQUEST_TIMEOUT)
                .callTimeout(REQUEST_TIMEOUT)
                .build();
    }

    @FunctionalInterface
    interface Lookup {
        List<InetAddress> resolve(String hostname) throws UnknownHostException;
    }

    /**
     * 连接期 DNS 钉扎（M1）：解析一次→按策略校验→把同一批地址交给 OkHttp 直连；
     * 白名单主机跳过地址分类（部署显式信任），地址不合法即让连接失败（不回落二次解析）。
     */
    static final class SourceDns implements Dns {

        private final CapabilitySourceProperties properties;
        private final Lookup lookup;

        SourceDns(CapabilitySourceProperties properties, Lookup lookup) {
            this.properties = properties;
            this.lookup = lookup;
        }

        @Override
        public List<InetAddress> lookup(String hostname) throws UnknownHostException {
            List<InetAddress> resolved = lookup.resolve(hostname);
            if (resolved == null || resolved.isEmpty()) {
                throw new UnknownHostException("外部来源域名未解析出地址");
            }
            String normalized = hostname == null ? "" : hostname.toLowerCase(Locale.ROOT);
            if (properties.allowedHosts().contains(normalized)) {
                return List.copyOf(resolved);
            }
            for (InetAddress address : resolved) {
                if (!allowedAddress(address, properties.allowLoopback())) {
                    throw new UnknownHostException("外部来源地址不被允许（内网/回环/元数据等目标已拒）");
                }
            }
            return List.copyOf(resolved);
        }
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
        try (Response response = exchange(
                url, "GET", null, "application/zip, application/octet-stream, */*")) {
            requireSuccess(response.code());
            var body = response.body();
            if (body == null) {
                throw unavailable("外部来源响应为空");
            }
            return readBounded(body.byteStream());
        } catch (IOException e) {
            throw unavailable("外部来源响应读取失败");
        }
    }

    private String request(String url, String method, String body) {
        try (Response response = exchange(url, method, body, "application/json")) {
            requireSuccess(response.code());
            var responseBody = response.body();
            if (responseBody == null) {
                return "";
            }
            byte[] bytes = readBounded(responseBody.byteStream());
            if (bytes.length > properties.maxResponseBytes()) {
                throw unavailable("外部来源响应超过读取上限");
            }
            return new String(bytes, java.nio.charset.StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw unavailable("外部来源响应读取失败");
        }
    }

    /** 手动跟随重定向（每跳重新 SSRF 校验；Dns 在连接期钉扎解析结果）。 */
    private Response exchange(String url, String method, String body, String accept) {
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
            Request.Builder builder = new Request.Builder()
                    .url(target.toString())
                    .header("Accept", accept);
            if (("PUT".equals(currentMethod) || "POST".equals(currentMethod))
                    && currentBody != null) {
                builder.method(currentMethod, RequestBody.create(
                        currentBody, MediaType.get("application/json; charset=utf-8")));
            } else {
                builder.get();
            }
            Response response;
            try {
                response = client.newCall(builder.build()).execute();
            } catch (IOException e) {
                throw unavailable("外部来源不可达");
            }
            if (!REDIRECT_STATUS.contains(response.code())) {
                return response;
            }
            String location = response.header("Location");
            response.close();
            if (location == null || location.isBlank()) {
                throw unavailable("外部来源跳转缺少地址");
            }
            // 307/308 保留方法与请求体；301/302/303 按 GET 处理（下载链路口径）
            if (response.code() != 307 && response.code() != 308) {
                currentMethod = "GET";
                currentBody = null;
            }
            try {
                target = target.resolve(location);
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

    /**
     * 目标地址准入（前置快速校验）：scheme、主机、IP 字面量直接判定；域名地址在**连接期**
     * 由 {@link SourceDns} 解析并钉扎校验（不在前置阶段做第二次解析，避免 TOCTOU）。
     * 部署白名单显式放行。
     */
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
        if (!isAddressLiteral(host)) {
            return;  // 域名：连接期 SourceDns 钉扎校验
        }
        String literal = host.startsWith("[") && host.endsWith("]")
                ? host.substring(1, host.length() - 1) : host;
        try {
            InetAddress address = InetAddress.getByName(literal);
            if (!allowedAddress(address, properties.allowLoopback())) {
                throw blocked();
            }
        } catch (UnknownHostException e) {
            throw blocked();
        }
    }

    /** 是否为 IP 字面量（IPv4 点分或含冒号的 IPv6）；字面量解析不触发 DNS。 */
    private static boolean isAddressLiteral(String host) {
        return host.contains(":") || host.matches("[0-9.]+");
    }

    static boolean allowedAddress(InetAddress address, boolean allowLoopback) {
        if (address.isLoopbackAddress()) {
            return allowLoopback;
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
                    return allowedAddress(mapped, allowLoopback);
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