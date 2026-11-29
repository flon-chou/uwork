package poc;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;

/** 本地 OpenAI 兼容仿真上游：记录收到的请求体，按脚本回放 SSE 行或一段 JSON。 */
final class FakeUpstream implements AutoCloseable {

    final AtomicReference<String> lastBody = new AtomicReference<>();
    volatile List<String> sseLines = List.of();
    volatile String jsonBody = "{}";

    private final HttpServer server;

    private FakeUpstream(HttpServer server) {
        this.server = server;
    }

    static FakeUpstream start() throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        FakeUpstream fake = new FakeUpstream(server);
        server.createContext("/v1/chat/completions", fake::handle);
        server.setExecutor(Executors.newCachedThreadPool());
        server.start();
        return fake;
    }

    String chatUrl() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/v1/chat/completions";
    }

    String baseUrl() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/v1";
    }

    private void handle(HttpExchange exchange) throws IOException {
        lastBody.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
        OutputStream out = exchange.getResponseBody();
        if (sseLines.isEmpty()) {
            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, bytes.length);
            out.write(bytes);
        } else {
            exchange.getResponseHeaders().set("Content-Type", "text/event-stream");
            exchange.sendResponseHeaders(200, 0);
            for (String line : sseLines) {
                out.write((line + "\n").getBytes(StandardCharsets.UTF_8));
            }
            out.flush();
        }
        exchange.close();
    }

    @Override
    public void close() {
        server.stop(0);
    }
}
