package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.relay.service.GatewayMetrics;
import com.uwork.server.common.ClockHolder;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import org.springframework.stereotype.Component;

/**
 * 渠道健康度（软件设计 §6.5.5）：内存态滑动窗口，只影响候选排序，不做硬门。
 * 排序在路由阶段（准入之前）生效——准入记录的首渠道、上游 ID 与成本因此恒等于实际首次发送。
 * 状态变化同步到渠道健康度仪表（软件设计 §6.9 可观测）。
 */
@Component
public class ChannelHealth {

    public static final Duration WINDOW = Duration.ofMinutes(10);
    public static final int THRESHOLD = 3;
    public static final Duration COOLDOWN = Duration.ofSeconds(60);

    private final ClockHolder clock;
    private final GatewayMetrics metrics;
    private final Map<String, Deque<Instant>> failures = new ConcurrentHashMap<>();
    private final Map<String, Instant> coolingUntil = new ConcurrentHashMap<>();

    public ChannelHealth(ClockHolder clock, GatewayMetrics metrics) {
        this.clock = clock;
        this.metrics = metrics;
    }

    /** 记一次失败；authFault 为真直接进入冷却，否则窗口内累计到阈值进入冷却。 */
    public void recordFailure(String channelId, String upstreamModelId, boolean authFault) {
        String key = key(channelId, upstreamModelId);
        Instant now = clock.now();
        // 窗口的追加、裁剪与计数在同一原子段内完成：并发请求打同一渠道时不共享裸改的非线程安全队列
        boolean[] reachedThreshold = {false};
        failures.compute(key, (k, existing) -> {
            Deque<Instant> window = existing == null ? new ArrayDeque<>() : existing;
            window.addLast(now);
            while (!window.isEmpty() && window.peekFirst().isBefore(now.minus(WINDOW))) {
                window.removeFirst();
            }
            reachedThreshold[0] = window.size() >= THRESHOLD;
            return window;
        });
        if (authFault || reachedThreshold[0]) {
            coolingUntil.put(key, now.plus(COOLDOWN));
        }
        publish(channelId);
    }

    /** 成功（含探活成功）复位该渠道及其全部模型级状态。 */
    public void recordSuccess(String channelId) {
        String prefix = channelId + "\u0000";
        failures.keySet().removeIf(k -> k.equals(channelId) || k.startsWith(prefix));
        coolingUntil.keySet().removeIf(k -> k.equals(channelId) || k.startsWith(prefix));
        publish(channelId);
    }

    /** 渠道级冷却：鉴权类故障或窗口内失败计满。 */
    public boolean isCooling(String channelId) {
        return isCooling(channelId, null);
    }

    /** 渠道×模型级冷却：该组合独立计数，不影响同渠道其他模型。 */
    public boolean isCooling(String channelId, String upstreamModelId) {
        Instant until = coolingUntil.get(key(channelId, upstreamModelId));
        return until != null && until.isAfter(clock.now());
    }

    /** 健康候选在前、冷却候选在后，两组内部保持传入顺序；全部冷却时顺序不变。 */
    public <T> List<T> order(List<T> candidates, Function<T, String> channelId, Function<T, String> modelId) {
        List<T> healthy = new ArrayList<>();
        List<T> cooling = new ArrayList<>();
        for (T candidate : candidates) {
            String id = channelId.apply(candidate);
            (isCooling(id) || isCooling(id, modelId.apply(candidate)) ? cooling : healthy).add(candidate);
        }
        healthy.addAll(cooling);
        return List.copyOf(healthy);
    }

    /** 仪表按需读取当前冷却状态（冷却到期自动回健康）；模型级冷却不拉低渠道级仪表。 */
    private void publish(String channelId) {
        metrics.health(channelId, () -> !isCooling(channelId));
    }

    private static String key(String channelId, String upstreamModelId) {
        return upstreamModelId == null ? channelId : channelId + "\u0000" + upstreamModelId;
    }
}
