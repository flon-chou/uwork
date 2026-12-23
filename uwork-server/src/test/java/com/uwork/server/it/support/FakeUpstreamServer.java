package com.uwork.server.it.support;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 本地 OpenAI 兼容仿真上游（P-8：被调的外部上游替身，非接口 mock 夹具）。
 * 回显收到的请求体与头、可控注入 5xx/断连/延迟、请求计数；支持脚本化 SSE 帧序列。
 * 另挂 /v1/messages 上下文（Anthropic 协议仿真，§6.9 2026-11-22）——与 chat 端点共用
 * 脚本/捕获机制，Anthropic 用量帧由用例经 setSseScript 提供。
 */
public final class FakeUpstreamServer {

    public record Captured(String method, String path, String body, Map<String, List<String>> headers) {}

    private final HttpServer server;
    private final ConcurrentLinkedQueue<Captured> captured = new ConcurrentLinkedQueue<>();
    private final AtomicInteger hits = new AtomicInteger();
    private volatile List<String> sseScript = List.of();
    private volatile String jsonBody = "{\"id\":\"chatcmpl-1\",\"choices\":[{\"message\":"
            + "{\"role\":\"assistant\",\"content\":\"hi\"},\"finish_reason\":\"stop\"}],"
            + "\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5}}";
    private volatile int failStatus = 0;
    private volatile String failBody = "{\"error\":{\"message\":\"injected\"}}";
    private volatile Map<String, List<String>> failHeaders = Map.of();
    private final AtomicInteger failRequestsRemaining = new AtomicInteger();
    // 闩锁流（T06 守卫-1）：先发 beforePause 后阻塞在 latch，放行后发 afterResume——确定性竞争窗口，
    // 不用随机 sleep 猜测流中观测时序
    private volatile CountDownLatch pauseLatch = null;
    private volatile List<String> beforePauseFrames = List.of();
    private volatile List<String> afterResumeFrames = List.of();

    private FakeUpstreamServer(HttpServer server) {
        this.server = server;
    }

    public static FakeUpstreamServer start() throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        FakeUpstreamServer fake = new FakeUpstreamServer(server);
        server.createContext("/v1/chat/completions", exchange -> fake.handleChat(exchange));
        server.createContext("/v1/messages", exchange -> fake.handleChat(exchange));
        server.createContext("/v1/embeddings", exchange -> fake.handleChat(exchange));
        server.createContext("/v1/reranks", exchange -> fake.handleChat(exchange));
        server.createContext("/api/v1/services/rerank/text-rerank/text-rerank",
                exchange -> fake.handleChat(exchange));
        server.createContext("/v1/models", exchange -> {
            byte[] body = "{\"data\":[]}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
        });
        server.start();
        return fake;
    }

    private void handleChat(com.sun.net.httpserver.HttpExchange exchange) throws IOException {
        hits.incrementAndGet();
        captured.add(new Captured(
                exchange.getRequestMethod(),
                exchange.getRequestURI().getPath(),
                new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8),
                exchange.getRequestHeaders()));
        int sequencedFailure = failRequestsRemaining.getAndUpdate(value -> Math.max(0, value - 1));
        int responseFailureStatus = sequencedFailure > 0 ? 500 : failStatus;
        if (responseFailureStatus > 0) {
            failHeaders.forEach((name, values) -> exchange.getResponseHeaders().put(name, values));
            byte[] body = failBody.getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(responseFailureStatus, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
            return;
        }
        if (pauseLatch != null) {
            exchange.getResponseHeaders().set("Content-Type", "text/event-stream");
            exchange.sendResponseHeaders(200, 0);
            try (OutputStream out = exchange.getResponseBody()) {
                for (String frame : beforePauseFrames) {
                    out.write(frame.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                }
                try {
                    pauseLatch.await(30, TimeUnit.SECONDS); // 阻塞中继；测试以库内状态判定，不猜窗口
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                for (String frame : afterResumeFrames) {
                    out.write(frame.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                }
            }
            return;
        }
        if (!sseScript.isEmpty()) {
            exchange.getResponseHeaders().set("Content-Type", "text/event-stream");
            exchange.sendResponseHeaders(200, 0);
            try (OutputStream out = exchange.getResponseBody()) {
                for (String frame : sseScript) {
                    out.write(frame.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                    if (slowScriptDelayMs > 0) {
                        try {
                            Thread.sleep(slowScriptDelayMs);
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                        }
                    }
                }
            }
            return;
        }
        byte[] body = jsonBody.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json");
        exchange.sendResponseHeaders(200, body.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(body);
        }
    }

    public void setSseScript(List<String> frames) {
        this.sseScript = List.copyOf(frames);
    }

    private volatile long slowScriptDelayMs = 0;

    /** 慢流脚本：逐帧发送且帧间延迟 delayMs（T08 恢复-5：有进度的慢流不被空闲看守误截断）。 */
    public void setSlowScript(List<String> frames, long delayMs) {
        this.sseScript = List.copyOf(frames);
        this.slowScriptDelayMs = delayMs;
    }

    /** 闩锁脚本模式：先发 beforePause、阻塞在 latch、放行后续发 afterResume（守卫-1 确定性窗口）。 */
    public void setLatchScript(List<String> beforePause, List<String> afterResume, CountDownLatch latch) {
        this.beforePauseFrames = List.copyOf(beforePause);
        this.afterResumeFrames = List.copyOf(afterResume);
        this.pauseLatch = latch;
    }

    public void setJsonBody(String body) {
        this.jsonBody = body;
    }

    public void setFailStatus(int status) {
        this.failStatus = status;
        this.failBody = "{\"error\":{\"message\":\"injected\"}}";
        this.failHeaders = Map.of();
    }

    /** 指定状态码、错误体与响应头的失败响应（Retry-After、脱敏摘要用例）。 */
    public void setFailResponse(int status, String body, Map<String, List<String>> headers) {
        this.failStatus = status;
        this.failBody = body;
        this.failHeaders = headers;
    }

    public void failRequestsBeforeSuccess(int count) {
        failRequestsRemaining.set(count);
    }

    public int requestCount() {
        return hits.get();
    }

    public List<Captured> capturedRequests() {
        return new ArrayList<>(captured);
    }

    public Captured lastRequest() {
        return captured.peek() == null ? null : new ArrayList<>(captured).get(captured.size() - 1);
    }

    public String baseUrl() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/v1";
    }

    /** Anthropic 协议渠道基址（上游转发拼 {base_url}/v1/messages，§6.9）。 */
    public String anthropicBaseUrl() {
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    public void stop() {
        server.stop(0);
    }
}
