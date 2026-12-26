package com.uwork.server.modelgateway.relay.manager;

import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import com.uwork.server.modelgateway.relay.model.Protocol;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.http.HttpHeaders;
import java.time.Duration;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 上游客户端（OkHttp 统一安全出口，不引 WebFlux/Reactor）。
 * T08 恢复-5：渠道超时约束连接与 Socket 读取，InputStream 体流空闲超过 BODY_IDLE_MS
 * 时取消底层 Call 并关闭响应。前者防无头响应，后者防「已发头不再发数据/慢流挂死」；
 * 任意成功 read 重置空闲计时，正常长回复不被误截断；任务在流关闭后归零。
 */
@Component
public class UpstreamClient {

    /** 未显式传请求超时时的默认值；网关按模型适配器超时显式传入。 */
    public static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(120);

    /** 体流空闲超时（毫秒）：无读进度超过该值即关闭；技术参数，测试可注入短值。 */
    private final long bodyIdleMs;

    /** 活跃看守任务计数（资源归零断言用）。 */
    private final java.util.concurrent.atomic.AtomicLong activeWatchdogTasks =
            new java.util.concurrent.atomic.AtomicLong();

    private final SafeUpstreamHttp http;

    /** 体流空闲看守（守护线程；每个活跃响应一个任务，流关闭即自取消）。 */
    private final ScheduledExecutorService watchdog = new ScheduledThreadPoolExecutor(
            1, r -> {
                Thread t = new Thread(r, "upstream-body-watchdog");
                t.setDaemon(true);
                return t;
            });

    public UpstreamClient(
            SafeUpstreamHttp http,
            @Value("${uwork.upstream.body-idle-ms:180000}") long bodyIdleMs) {
        this.http = http;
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

    /** 按渠道超时约束连接与 Socket 读取；响应体空闲由独立看守更早收尾。 */
    public UpstreamResponse send(
            String baseUrl, String apiKey, byte[] body, boolean stream, boolean anthropicProtocol,
            Duration requestTimeout) throws IOException, InterruptedException {
        return send(baseUrl, apiKey, body, stream, anthropicProtocol, requestTimeout, false);
    }

    public UpstreamResponse send(
            String baseUrl, String apiKey, byte[] body, boolean stream, boolean anthropicProtocol,
            Duration requestTimeout, boolean strictUpstream) throws IOException, InterruptedException {
        return execute(ChannelUpstreamRequest.chatRequest(
                baseUrl, apiKey, body, stream,
                anthropicProtocol ? Protocol.ANTHROPIC : Protocol.OPENAI), requestTimeout, strictUpstream);
    }

    /** 统一嵌入出口上游发送（§6.5.6）：仅 openai 协议，请求路径 /embeddings。 */
    public UpstreamResponse sendEmbeddings(
            String baseUrl, String apiKey, byte[] body, Duration requestTimeout)
            throws IOException, InterruptedException {
        return execute(ChannelUpstreamRequest.embeddingsRequest(baseUrl, apiKey, body),
                requestTimeout, false);
    }

    /** 统一重排出口上游发送（§6.5.7）：请求地址由渠道运行配置解析（原生端点或自定义 /reranks）。 */
    public UpstreamResponse sendRerank(
            String rerankUrl, String apiKey, byte[] body, Duration requestTimeout)
            throws IOException, InterruptedException {
        return execute(ChannelUpstreamRequest.rerankRequest(rerankUrl, apiKey, body), requestTimeout, false);
    }

    /** 统一决策出口上游发送（§6.5.8）：目标为渠道配置的完整决策端点。 */
    public UpstreamResponse sendDecision(
            String decisionUrl, String apiKey, byte[] body, Duration requestTimeout)
            throws IOException, InterruptedException {
        return execute(ChannelUpstreamRequest.decisionRequest(decisionUrl, apiKey, body), requestTimeout, false);
    }

    private UpstreamResponse execute(
            okhttp3.Request request, Duration requestTimeout, boolean strictUpstream)
            throws IOException, InterruptedException {
        SafeUpstreamHttp.Handle response = http.send(request, requestTimeout, strictUpstream);
        InputStream responseBody = response.body() == null
                ? InputStream.nullInputStream()
                : response.body().byteStream();
        return new UpstreamResponse(
                response.code(),
                response.header("content-type") == null
                        ? "application/json"
                        : response.header("content-type"),
                watchBodyIdle(responseBody, response::close),
                HttpHeaders.of(response.headers().toMultimap(), (name, value) -> true));
    }

    /** 体流空闲看守包装：无进度超过 bodyIdleMs 即 close（取消底层连接），中继读立即抛错进入收尾。 */
    private InputStream watchBodyIdle(InputStream body, Runnable closeResponse) {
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
                try {
                    super.close();
                } finally {
                    closeResponse.run();
                }
            }
        };
        if (bodyIdleMs <= 0) {
            return watched;
        }
        task.set(watchdog.scheduleAtFixedRate(() -> {
            long idle = System.currentTimeMillis() - lastProgress.get();
            if (idle > bodyIdleMs) {
                try {
                    watched.close(); // 关闭响应即取消连接，中继读抛 IOException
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

    public record UpstreamResponse(
            int statusCode, String contentType, InputStream body,
            java.net.http.HttpHeaders headers) {}
}
