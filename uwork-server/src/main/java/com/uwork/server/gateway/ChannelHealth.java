package com.uwork.server.gateway;

import com.uwork.server.shared.ClockHolder;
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

/** 渠道健康度（软件设计 §6.5.5）：内存态滑动窗口，只影响候选排序，不做硬门。 */
@Component
public class ChannelHealth {

    public static final Duration WINDOW = Duration.ofMinutes(10);
    public static final int THRESHOLD = 3;
    public static final Duration COOLDOWN = Duration.ofSeconds(60);

    private final ClockHolder clock;
    private final Map<String, Deque<Instant>> failures = new ConcurrentHashMap<>();
    private final Map<String, Instant> coolingUntil = new ConcurrentHashMap<>();

    public ChannelHealth(ClockHolder clock) {
        this.clock = clock;
    }

    /** 记一次失败；authFault 为真直接进入冷却，否则窗口内累计到阈值进入冷却。 */
    public void recordFailure(String channelId, String upstreamModelId, boolean authFault) {
        String key = key(channelId, upstreamModelId);
        Instant now = clock.now();
        Deque<Instant> window = failures.computeIfAbsent(key, k -> new ArrayDeque<>());
        window.addLast(now);
        while (!window.isEmpty() && window.peekFirst().isBefore(now.minus(WINDOW))) {
            window.removeFirst();
        }
        if (authFault || window.size() >= THRESHOLD) {
            coolingUntil.put(key, now.plus(COOLDOWN));
        }
    }

    /** 成功（含探活成功）复位该渠道及其全部模型级状态。 */
    public void recordSuccess(String channelId) {
        String prefix = channelId + "\u0000";
        failures.keySet().removeIf(k -> k.equals(channelId) || k.startsWith(prefix));
        coolingUntil.keySet().removeIf(k -> k.equals(channelId) || k.startsWith(prefix));
    }

    public boolean isCooling(String channelId) {
        return isCooling(channelId, null);
    }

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

    private static String key(String channelId, String upstreamModelId) {
        return upstreamModelId == null ? channelId : channelId + "\u0000" + upstreamModelId;
    }
}
