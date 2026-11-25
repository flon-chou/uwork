package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 一次性连接预检，不落库、不保存密钥、不记录原始上游异常。 */
@Service
public class ChannelPreflightService {

    private final ChannelAdapterService adapters;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    public ChannelPreflightService(ChannelAdapterService adapters) {
        this.adapters = adapters;
    }

    public PreflightResult preflight(
            String provider, String apiKey, String customBaseUrl, String customProtocol) {
        ChannelRuntimeConfig config = adapters.resolve(provider, customBaseUrl, customProtocol);
        return check(config, apiKey);
    }

    public PreflightResult check(ChannelRuntimeConfig config, String apiKey) {
        ChannelUpstreamRequest.validateApiKey(apiKey);
        HttpRequest request = ChannelUpstreamRequest.preflightRequest(
                config.baseUrl(), apiKey, config.protocol(), Duration.ofMillis(config.timeoutMs()));
        Instant checkedAt = Instant.now();
        long start = System.nanoTime();
        try {
            HttpResponse<Void> response = http.send(request, HttpResponse.BodyHandlers.discarding());
            boolean ok = response.statusCode() >= 200 && response.statusCode() < 300;
            return new PreflightResult(
                    ok,
                    response.statusCode(),
                    elapsedMs(start),
                    checkedAt,
                    ok ? null : "上游返回 " + response.statusCode());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return failure(checkedAt, start);
        } catch (Exception e) {
            return failure(checkedAt, start);
        }
    }

    public void requireSuccessful(PreflightResult result) {
        if (!result.ok()) {
            throw new ApiException(
                    ApiError.GATEWAY_UPSTREAM_ERROR,
                    HttpStatus.BAD_GATEWAY,
                    "渠道连接预检失败，请检查地址、协议与密钥")
                    .withProperty("http_status", result.httpStatus() == null ? -1 : result.httpStatus());
        }
    }

    private static PreflightResult failure(Instant checkedAt, long start) {
        return new PreflightResult(
                false, null, elapsedMs(start), checkedAt, "渠道连接配置无效或上游请求失败");
    }

    private static long elapsedMs(long start) {
        return (System.nanoTime() - start) / 1_000_000;
    }

    public record PreflightResult(
            boolean ok,
            @com.fasterxml.jackson.annotation.JsonProperty("http_status") Integer httpStatus,
            @com.fasterxml.jackson.annotation.JsonProperty("latency_ms") long latencyMs,
            @com.fasterxml.jackson.annotation.JsonProperty("checked_at") Instant checkedAt,
            String error) {}
}
