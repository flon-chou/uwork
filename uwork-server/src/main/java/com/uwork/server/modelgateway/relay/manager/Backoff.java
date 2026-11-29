package com.uwork.server.modelgateway.relay.manager;

import java.security.SecureRandom;
import java.time.Duration;
import java.util.function.DoubleSupplier;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/** 重试间隔：500 毫秒起倍增、上限 8 秒、抖动 ±20%，尊重 Retry-After（上限 30 秒）；常量不设配置面。 */
@Component
public class Backoff {

    public static final Duration BASE = Duration.ofMillis(500);
    public static final Duration MAX = Duration.ofSeconds(8);
    public static final Duration RETRY_AFTER_MAX = Duration.ofSeconds(30);

    /// 休眠器抽象：生产用 Thread.sleep，测试注入记录器
    public interface Sleeper {
        void sleep(Duration duration) throws InterruptedException;
    }

    private final Sleeper sleeper;
    private final DoubleSupplier jitter;

    @Autowired
    public Backoff() {
        this(Thread::sleep, new SecureRandom()::nextDouble);
    }

    public Backoff(Sleeper sleeper, DoubleSupplier jitter) {
        this.sleeper = sleeper;
        this.jitter = jitter;
    }

    /** attempt 从 0 起；retryAfter 为非负秒数时优先（不抖动、封顶 30 秒），否则回退指数退避。 */
    public Duration delayFor(int attempt, String retryAfterHeader) {
        if (retryAfterHeader != null) {
            try {
                long seconds = Long.parseLong(retryAfterHeader.strip());
                if (seconds >= 0) {
                    return Duration.ofSeconds(Math.min(seconds, RETRY_AFTER_MAX.toSeconds()));
                }
            } catch (NumberFormatException ignored) {
                // 非 RFC 秒数格式（如 HTTP-date）按指数退避处理
            }
        }
        Duration base = BASE;
        for (int i = 0; i < attempt && base.compareTo(MAX) < 0; i++) {
            base = base.multipliedBy(2);
        }
        if (base.compareTo(MAX) > 0) {
            base = MAX;
        }
        return Duration.ofMillis(Math.round(base.toMillis() * (0.8 + 0.4 * jitter.getAsDouble())));
    }

    public void pause(int attempt, String retryAfterHeader) throws InterruptedException {
        sleeper.sleep(delayFor(attempt, retryAfterHeader));
    }
}
