package com.uwork.server.gateway;

import com.uwork.server.admin.AdminAuditWriter;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import org.springframework.stereotype.Service;

/** 渠道探活（软件设计 §6.9：不发用户流量，R16）；探活结果与时间落审计行（DDL 无探活列，与 P-9 审计口径同型）。 */
@Service
public class ChannelProbeService {

    private final ChannelAdminService admin;
    private final AdminAuditWriter audit;
    private final HttpClient http =
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    public ChannelProbeService(ChannelAdminService admin, AdminAuditWriter audit) {
        this.admin = admin;
        this.audit = audit;
    }

    public ProbeResult probe(ChannelRepository.ChannelRow channel) {
        Instant checkedAt = Instant.now();
        long start = System.nanoTime();
        boolean ok = false;
        Integer httpStatus = null;
        String error = null;
        try {
            String key = admin.decryptKey(channel);
            HttpRequest request = ChannelUpstreamRequest.modelsRequest(
                    channel.baseUrl(), key, Duration.ofSeconds(10));
            HttpResponse<Void> response = http.send(request, HttpResponse.BodyHandlers.discarding());
            httpStatus = response.statusCode();
            ok = response.statusCode() >= 200 && response.statusCode() < 300;
            if (!ok) {
                error = "上游返回 " + response.statusCode();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            error = "渠道连接配置无效或上游请求失败";
        } catch (Exception e) {
            // 异常消息可能包含请求头或存储值，只对外返回固定失败文案。
            error = "渠道连接配置无效或上游请求失败";
        }
        long latencyMs = (System.nanoTime() - start) / 1_000_000;
        audit.write(
                "admin.channel.probed",
                "model_channel",
                channel.id(),
                null,
                Map.of(
                        "ok", ok,
                        "http_status", httpStatus == null ? -1 : httpStatus,
                        "latency_ms", latencyMs));
        return new ProbeResult(ok, httpStatus, latencyMs, checkedAt, error);
    }

    public record ProbeResult(boolean ok, Integer http_status, long latency_ms, Instant checked_at, String error) {}
}
