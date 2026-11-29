package com.uwork.server.modelgateway.relay.manager;

import java.io.IOException;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.SocketAddress;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import okhttp3.Call;
import okhttp3.Headers;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.springframework.stereotype.Component;

/** 渠道统一 HTTP 出口：安全 DNS 直连、禁止重定向与代理，按请求约束 Socket 超时。 */
@Component
public final class SafeUpstreamHttp {

    private final OkHttpClient client;
    private final OkHttpClient strictClient;

    public SafeUpstreamHttp() {
        this(new SafeDns());
    }

    public SafeUpstreamHttp(SafeDns dns) {
        client = build(dns);
        strictClient = build(new SafeDns(dns.lookupOf(), true));
    }

    private static OkHttpClient build(SafeDns dns) {
        return new OkHttpClient.Builder()
                .dns(dns)
                .followRedirects(false)
                .followSslRedirects(false)
                .proxySelector(new ProxySelector() {
                    @Override
                    public List<Proxy> select(URI uri) {
                        return List.of(Proxy.NO_PROXY);
                    }

                    @Override
                    public void connectFailed(URI url, SocketAddress address, IOException failure) {
                    }
                })
                .connectTimeout(Duration.ofSeconds(5))
                .build();
    }

    public Handle send(Request request, Duration timeout) throws IOException {
        return send(request, timeout, false);
    }

    public Handle send(Request request, Duration timeout, boolean strict) throws IOException {
        Call call = (strict ? strictClient : client).newBuilder()
                .connectTimeout(timeout)
                .readTimeout(timeout)
                .writeTimeout(timeout)
                .callTimeout(Duration.ZERO)
                .build()
                .newCall(request);
        return new Handle(call.execute(), call);
    }

    public record Handle(Response response, Call call) implements AutoCloseable {
        public int code() {
            return response.code();
        }

        String header(String name) {
            return response.header(name);
        }

        Headers headers() {
            return response.headers();
        }

        public ResponseBody body() {
            return response.body();
        }

        @Override
        public void close() {
            call.cancel();
            response.close();
        }
    }
}
