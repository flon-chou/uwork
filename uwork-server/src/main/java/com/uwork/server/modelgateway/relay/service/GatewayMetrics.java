package com.uwork.server.modelgateway.relay.service;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;
import org.springframework.stereotype.Component;

/** 网关指标（软件设计 §6.9 可观测）：标签只取低基数值，渠道以 ID 为标签。 */
@Component
public class GatewayMetrics {

    private final MeterRegistry registry;
    private final Map<String, BooleanSupplier> healthy = new ConcurrentHashMap<>();

    public GatewayMetrics(MeterRegistry registry) {
        this.registry = registry;
    }

    public void recordCall(String outcome, String protocol, boolean stream, Duration duration) {
        Timer.builder("uwork.gateway.call.duration")
                .tag("outcome", outcome)
                .tag("protocol", protocol)
                .tag("stream", Boolean.toString(stream))
                .register(registry)
                .record(duration);
    }

    public void attempt(String outcome, String channelId) {
        Counter.builder("uwork.gateway.attempt")
                .tag("outcome", outcome)
                .tag("channel", channelId)
                .register(registry)
                .increment();
    }

    public void retry() {
        Counter.builder("uwork.gateway.retry").register(registry).increment();
    }

    public void switchChannel() {
        Counter.builder("uwork.gateway.switch").register(registry).increment();
    }

    public void replay() {
        Counter.builder("uwork.gateway.replay").register(registry).increment();
    }

    public void conflict() {
        Counter.builder("uwork.gateway.conflict").register(registry).increment();
    }

    public void reject(String code) {
        Counter.builder("uwork.gateway.reject").tag("code", code).register(registry).increment();
    }

    public void channelFault(String reason) {
        Counter.builder("uwork.gateway.channel_fault").tag("reason", reason).register(registry).increment();
    }

    /** 渠道健康度仪表：1 健康、0 冷却（固定值版本，供一次性快照使用）。 */
    public void health(String channelId, boolean isHealthy) {
        health(channelId, () -> isHealthy);
    }

    /**
     * 渠道健康度仪表：按需读取供应器，冷却到期等状态变化无需重复上报即自动反映。
     * 仪表强引用状态表：Micrometer 默认弱引用状态对象，被回收后读数会变 NaN。
     */
    public void health(String channelId, BooleanSupplier isHealthy) {
        healthy.put(channelId, isHealthy);
        Gauge.builder("uwork.gateway.channel_health", healthy,
                        state -> state.get(channelId).getAsBoolean() ? 1 : 0)
                .tag("channel", channelId)
                .strongReference(true)
                .register(registry);
    }
}
