package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.relay.manager.SafeUpstreamHttp;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.time.Duration;
import java.time.Instant;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 一次性连接预检，不落库、不保存密钥、不记录原始上游异常。 */
@Service
public class ChannelPreflightService {

    private final ChannelAdapterService adapters;
    private final SafeUpstreamHttp http;

    public ChannelPreflightService(ChannelAdapterService adapters, SafeUpstreamHttp http) {
        this.adapters = adapters;
        this.http = http;
    }

    public PreflightResult preflight(
            String provider, String apiKey, String customBaseUrl, String customProtocol) {
        ChannelRuntimeConfig config = adapters.resolve(provider, customBaseUrl, customProtocol);
        return check(config, apiKey);
    }

    public PreflightResult check(ChannelRuntimeConfig config, String apiKey) {
        ChannelUpstreamRequest.validateApiKey(apiKey);
        var request = ChannelUpstreamRequest.preflightRequest(
                config.baseUrl(), apiKey, config.protocol());
        Instant checkedAt = Instant.now();
        long start = System.nanoTime();
        try (SafeUpstreamHttp.Handle response = http.send(
                request, Duration.ofMillis(config.timeoutMs()))) {
            boolean ok = response.code() >= 200 && response.code() < 300;
            return new PreflightResult(
                    ok,
                    response.code(),
                    elapsedMs(start),
                    checkedAt,
                    ok ? null : "上游返回 " + response.code());
        } catch (Exception e) {
            return failure(checkedAt, start);
        }
    }

    public void requireSuccessful(PreflightResult result) {
        if (!result.ok()) {
            throw new ApiException(
                    ApiError.GATEWAY_CHANNEL_UNAVAILABLE,
                    HttpStatus.SERVICE_UNAVAILABLE,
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
