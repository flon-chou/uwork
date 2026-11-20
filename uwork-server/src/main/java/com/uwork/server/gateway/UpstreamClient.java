package com.uwork.server.gateway;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import org.springframework.stereotype.Component;

/** 上游客户端（P-1：JDK java.net.http.HttpClient，不引 WebFlux/Reactor）。 */
@Component
public class UpstreamClient {

    private final HttpClient http =
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    public UpstreamResponse send(
            String baseUrl, String apiKey, byte[] body, boolean stream) throws IOException, InterruptedException {
        HttpRequest.Builder builder = HttpRequest.newBuilder()
                .uri(URI.create(stripTrailingSlash(baseUrl) + "/chat/completions"))
                .timeout(Duration.ofSeconds(120))
                .header("Authorization", "Bearer " + apiKey)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(body));
        if (stream) {
            builder.header("Accept", "text/event-stream");
        }
        HttpResponse<InputStream> response =
                http.send(builder.build(), HttpResponse.BodyHandlers.ofInputStream());
        return new UpstreamResponse(
                response.statusCode(),
                response.headers().firstValue("content-type").orElse("application/json"),
                response.body(),
                response.headers());
    }

    private static String stripTrailingSlash(String url) {
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    }

    public record UpstreamResponse(
            int statusCode, String contentType, InputStream body,
            java.net.http.HttpHeaders headers) {}
}
