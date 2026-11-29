package relay.manager;

import com.uwork.server.modelgateway.relay.manager.SafeDns;
import com.uwork.server.modelgateway.relay.manager.SafeUpstreamHttp;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import com.uwork.server.common.ApiException;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class SafeUpstreamHttpTest {

    @Test
    void dns结果直连且单请求只解析一次防rebinding() throws Exception {
        AtomicInteger lookups = new AtomicInteger();
        AtomicInteger hits = new AtomicInteger();
        SafeDns dns = new SafeDns(hostname -> {
            if (lookups.incrementAndGet() == 1) {
                return List.of(InetAddress.getByName("127.0.0.1"));
            }
            return List.of(InetAddress.getByName("169.254.169.254"));
        });
        SafeUpstreamHttp http = new SafeUpstreamHttp(dns);
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/models", exchange -> {
            hits.incrementAndGet();
            byte[] body = "{\"data\":[]}".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        try {
            var request = ChannelUpstreamRequest.modelsRequest(
                    "http://channel.test:" + server.getAddress().getPort() + "/v1", "sk-test");
            try (var response = http.send(request, Duration.ofSeconds(3))) {
                assertThat(response.code()).isEqualTo(200);
                assertThat(response.body().string()).isEqualTo("{\"data\":[]}");
            }
            assertThat(lookups.get()).isEqualTo(1);
            assertThat(hits.get()).isEqualTo(1);
        } finally {
            server.stop(0);
        }
    }

    @Test
    void 重定向明确不跟随且不访问目标() throws Exception {
        AtomicInteger targetHits = new AtomicInteger();
        SafeUpstreamHttp http = new SafeUpstreamHttp();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/models", exchange -> {
            exchange.getResponseHeaders().set("Location",
                    "http://channel.test:" + server.getAddress().getPort() + "/redirect-target");
            exchange.sendResponseHeaders(302, -1);
            exchange.close();
        });
        server.createContext("/redirect-target", exchange -> {
            targetHits.incrementAndGet();
            exchange.sendResponseHeaders(200, -1);
            exchange.close();
        });
        server.start();
        try {
            var request = ChannelUpstreamRequest.modelsRequest(
                    "http://127.0.0.1:" + server.getAddress().getPort() + "/v1", "sk-test");
            try (var response = http.send(request, Duration.ofSeconds(3))) {
                assertThat(response.code()).isEqualTo(302);
            }
            assertThat(targetHits.get()).isZero();
        } finally {
            server.stop(0);
        }
    }

    @Test
    void dns任一解析结果命中禁段即整体拒绝() throws UnknownHostException {
        SafeDns dns = new SafeDns(hostname -> List.of(
                InetAddress.getByName("10.0.0.8"),
                InetAddress.getByName("169.254.169.254")));

        assertThatThrownBy(() -> dns.lookup("upstream.example"))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("禁段");
    }

    @Test
    void 云元数据主机名不进入DNS解析() {
        AtomicInteger lookups = new AtomicInteger();
        SafeDns dns = new SafeDns(hostname -> {
            lookups.incrementAndGet();
            return List.of(InetAddress.getByName("10.0.0.8"));
        });

        assertThatThrownBy(() -> dns.lookup("metadata.google.internal"))
                .isInstanceOf(UnknownHostException.class);
        assertThat(lookups.get()).isZero();
    }

    @Test
    void 严格出口拒绝解析到回环的主机() throws Exception {
        SafeDns strict = new SafeDns(host -> List.of(InetAddress.getLoopbackAddress()), true);
        SafeUpstreamHttp http = new SafeUpstreamHttp(strict);
        assertThatThrownBy(() -> http.send(
                new okhttp3.Request.Builder().url("http://example.test/v1/models").build(),
                Duration.ofSeconds(2), true))
                .isInstanceOfSatisfying(ApiException.class, failure ->
                        assertThat(failure.code()).isEqualTo("GATEWAY_PARAM_REJECTED"));
    }
}
