package com.uwork.server.gateway;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 上游客户端（P-1：JDK java.net.http.HttpClient，不引 WebFlux/Reactor）。
 * T08 恢复-5：HTTP 请求超时（按渠道配置，约束到收到响应头）与 InputStream 体流超时
 * （体流空闲无进度超过 BODY_IDLE_MS 即以 JDK 公开 close() 关闭——关闭即取消底层连接）
 * 是两种不同超时：前者防无头响应，后者防「已发头不再发数据/慢流挂死」；进度（任意成功 read）
 * 即重置空闲计时，正常长回复不被误截断。调度线程与任务在流关闭后归零，无永久占用。
 */
@Component
public class UpstreamClient {

    /** 未显式传请求超时时的兼容缺省值；网关按渠道 retry_policy.timeout_ms 显式传入。 */
    public static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(120);

    /** 体流空闲超时（毫秒）：无读进度超过该值即关闭；技术参数，测试可注入短值。 */
    private final long bodyIdleMs;

    /** 活跃看守任务计数（资源归零断言用）。 */
    private final java.util.concurrent.atomic.AtomicLong activeWatchdogTasks =
            new java.util.concurrent.atomic.AtomicLong();

    private final HttpClient http =
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    /** 体流空闲看守（守护线程；每个活跃响应一个任务，流关闭即自取消）。 */
    private final ScheduledExecutorService watchdog = new ScheduledThreadPoolExecutor(
            1, r -> {
                Thread t = new Thread(r, "upstream-body-watchdog");
                t.setDaemon(true);
                return t;
            });

    public UpstreamClient(
            @Value("${uwork.upstream.body-idle-ms:60000}") long bodyIdleMs) {
        this.bodyIdleMs = bodyIdleMs;
    }

    public UpstreamResponse send(
            String baseUrl, String apiKey, byte[] body, boolean stream) throws IOException, InterruptedException {
        return send(baseUrl, apiKey, body, stream, false);
    }

    /**
     * 上游发送（协议参数化，§6.9 2026-11-22）：openai→{base_url}/chat/completions＋
     * Authorization Bearer；anthropic→{base_url}/v1/messages＋x-api-key＋anthropic-version。
     */
    public UpstreamResponse send(
            String baseUrl, String apiKey, byte[] body, boolean stream, boolean anthropicProtocol)
            throws IOException, InterruptedException {
        return send(baseUrl, apiKey, body, stream, anthropicProtocol, REQUEST_TIMEOUT);
    }

    /** 按渠道请求超时发送；该超时只约束响应头，响应体的空闲语义仍由独立看守负责。 */
    public UpstreamResponse send(
            String baseUrl, String apiKey, byte[] body, boolean stream, boolean anthropicProtocol,
            Duration requestTimeout) throws IOException, InterruptedException {
        HttpRequest.Builder builder = HttpRequest.newBuilder()
                .uri(URI.create(stripTrailingSlash(baseUrl)
                        + (anthropicProtocol ? "/v1/messages" : "/chat/completions")))
                .timeout(requestTimeout)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(body));
        if (anthropicProtocol) {
            builder.header("x-api-key", apiKey).header("anthropic-version", "2023-06-01");
        } else {
            builder.header("Authorization", "Bearer " + apiKey);
        }
        if (stream) {
            builder.header("Accept", "text/event-stream");
        }
        HttpResponse<InputStream> response =
                http.send(builder.build(), HttpResponse.BodyHandlers.ofInputStream());
        return new UpstreamResponse(
                response.statusCode(),
                response.headers().firstValue("content-type").orElse("application/json"),
                watchBodyIdle(response.body()),
                response.headers());
    }

    /** 体流空闲看守包装：无进度超过 bodyIdleMs 即 close（取消底层连接），中继读立即抛错进入收尾。 */
    private InputStream watchBodyIdle(InputStream body) {
        if (bodyIdleMs <= 0) {
            return body; // 测试显式关闭看守
        }
        AtomicLong lastProgress = new AtomicLong(System.currentTimeMillis());
        java.util.concurrent.atomic.AtomicReference<ScheduledFuture<?>> task =
                new java.util.concurrent.atomic.AtomicReference<>();
        InputStream watched = new FilterInputStream(body) {
            @Override
            public int read() throws IOException {
                int value = super.read();
                lastProgress.set(System.currentTimeMillis());
                return value;
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                int n = super.read(b, off, len);
                lastProgress.set(System.currentTimeMillis());
                return n;
            }

            @Override
            public void close() throws IOException {
                ScheduledFuture<?> scheduled = task.get();
                if (scheduled != null && scheduled.cancel(false)) {
                    activeWatchdogTasks.decrementAndGet(); // 关闭即取消看守任务（资源归零）
                }
                super.close();
            }
        };
        task.set(watchdog.scheduleAtFixedRate(() -> {
            long idle = System.currentTimeMillis() - lastProgress.get();
            if (idle > bodyIdleMs) {
                try {
                    watched.close(); // JDK 公开关闭能力：关闭即取消连接，中继读抛 IOException
                } catch (IOException ignored) {
                    // 关闭失败不影响看守退出，底层连接随请求结束回收
                }
            }
        }, bodyIdleMs / 2, bodyIdleMs / 2, TimeUnit.MILLISECONDS));
        activeWatchdogTasks.incrementAndGet();
        return watched;
    }

    /** 活跃看守任务数（资源归零断言用）。 */
    public long activeWatchdogs() {
        return activeWatchdogTasks.get();
    }

    private static String stripTrailingSlash(String url) {
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    }

    public record UpstreamResponse(
            int statusCode, String contentType, InputStream body,
            java.net.http.HttpHeaders headers) {}
}
