package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.common.AuditPort;
import com.uwork.server.modelgateway.channel.service.ChannelPreflightService.PreflightResult;
import java.time.Instant;
import java.util.Map;
import org.springframework.stereotype.Service;

/** 渠道探活：复用一次性预检，结果持久化到渠道并落元数据审计。 */
@Service
public class ChannelProbeService {

    private final ChannelAdminService admin;
    private final ChannelPreflightService preflight;
    private final AuditPort audit;
    private final ChannelHealth health;

    public ChannelProbeService(
            ChannelAdminService admin, ChannelPreflightService preflight, AuditPort audit,
            ChannelHealth health) {
        this.admin = admin;
        this.preflight = preflight;
        this.audit = audit;
        this.health = health;
    }

    public ProbeResult probe(ChannelDO channel) {
        PreflightResult result;
        try {
            result = preflight.check(admin.runtimeConfig(channel), admin.decryptKey(channel));
        } catch (Exception e) {
            result = new PreflightResult(
                    false,
                    null,
                    0,
                    Instant.now(),
                    "渠道连接配置无效或上游请求失败");
        }
        admin.recordProbe(channel.id(), result);
        if (result.ok()) {
            health.recordSuccess(channel.id()); // 探活成功复位健康度（软件设计 §6.5.5）
        }
        audit.write(
                "admin.channel.probed",
                "model_channel",
                channel.id(),
                null,
                Map.of(
                        "ok", result.ok(),
                        "http_status", result.httpStatus() == null ? -1 : result.httpStatus(),
                        "latency_ms", result.latencyMs()));
        return new ProbeResult(
                result.ok(),
                result.httpStatus(),
                result.latencyMs(),
                result.checkedAt(),
                result.error());
    }

    public record ProbeResult(boolean ok, Integer http_status, long latency_ms, Instant checked_at, String error) {}
}
