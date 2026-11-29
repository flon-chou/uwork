package com.uwork.server.catalog.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashMap;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * detail 频控（§4.9：单账号 60 次/分钟【示例值】，配置键注入）：滑动窗口内存实现；
 * 超限抛 EXPERT_RATE_LIMITED（429）。MVP 单实例内存口径，多实例部署演进位不引入。
 */
@Component
public class DetailRateLimiter {

    private final int limitPerMinute;
    private final ClockHolder clock;
    private final Map<String, Deque<Instant>> windows = new HashMap<>();

    public DetailRateLimiter(
            @Value("${uwork.expert.detail-rate-limit-per-minute:60}") int limitPerMinute,
            ClockHolder clock) {
        this.limitPerMinute = limitPerMinute;
        this.clock = clock;
    }

    public void check(String accountId) {
        Instant now = clock.now();
        Instant floor = now.minus(Duration.ofMinutes(1));
        synchronized (windows) {
            Deque<Instant> window = windows.computeIfAbsent(accountId, key -> new ArrayDeque<>());
            while (!window.isEmpty() && window.peekFirst().isBefore(floor)) {
                window.pollFirst();
            }
            if (window.size() >= limitPerMinute) {
                throw new ApiException(
                        ApiError.EXPERT_RATE_LIMITED,
                        HttpStatus.TOO_MANY_REQUESTS,
                        "detail 请求超过频控上限（" + limitPerMinute + " 次/分钟），请稍后重试");
            }
            window.addLast(now);
        }
    }
}
