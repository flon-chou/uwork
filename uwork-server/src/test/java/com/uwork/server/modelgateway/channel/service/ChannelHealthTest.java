package channel.service;

import com.uwork.server.modelgateway.channel.service.ChannelHealth;
import com.uwork.server.modelgateway.relay.service.GatewayMetrics;
import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.common.ClockHolder;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

/** 渠道健康度（软件设计 §6.5.5）：窗口、计满、复位、全冷却放行与仪表同步。 */
class ChannelHealthTest {

    private static final class MutableClock extends Clock {
        private Instant now = Instant.parse("2026-11-28T00:00:00Z");

        void advance(Duration d) {
            now = now.plus(d);
        }

        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return now; }
    }

    private final MutableClock clock = new MutableClock();
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final ChannelHealth health = new ChannelHealth(new ClockHolder(clock), new GatewayMetrics(registry));

    @Test
    void 连续失败三次进入冷却且成功复位() {
        health.recordFailure("c1", null, false);
        health.recordFailure("c1", null, false);
        assertThat(health.isCooling("c1")).isFalse();
        health.recordFailure("c1", null, false);
        assertThat(health.isCooling("c1")).isTrue();
        health.recordSuccess("c1");
        assertThat(health.isCooling("c1")).isFalse();
    }

    @Test
    void 鉴权故障直接计满且六十秒后自动恢复() {
        health.recordFailure("c1", null, true);
        assertThat(health.isCooling("c1")).isTrue();
        clock.advance(Duration.ofSeconds(61));
        assertThat(health.isCooling("c1")).isFalse();
    }

    @Test
    void 模型级故障只冷却该组合() {
        health.recordFailure("c1", "m-404", false);
        health.recordFailure("c1", "m-404", false);
        health.recordFailure("c1", "m-404", false);
        assertThat(health.isCooling("c1", "m-404")).isTrue();
        assertThat(health.isCooling("c1", "m-other")).isFalse();
        assertThat(health.isCooling("c1")).isFalse();
    }

    @Test
    void 排序只把冷却候选后移且不剔除() {
        health.recordFailure("c2", null, true);
        List<String> ordered = health.order(List.of("c1", "c2", "c3"), c -> c, c -> "m");
        assertThat(ordered).containsExactly("c1", "c3", "c2");
    }

    @Test
    void 全部冷却时按原序放行() {
        health.recordFailure("c1", null, true);
        health.recordFailure("c2", null, true);
        health.recordFailure("c3", null, true);
        assertThat(health.order(List.of("c2", "c1", "c3"), c -> c, c -> "m"))
                .containsExactly("c2", "c1", "c3");
    }

    @Test
    void 滑动窗口外的旧失败不再计数() {
        health.recordFailure("c1", null, false);
        health.recordFailure("c1", null, false);
        clock.advance(Duration.ofMinutes(11));
        // 窗口内只剩这一次，不触发冷却
        health.recordFailure("c1", null, false);
        assertThat(health.isCooling("c1")).isFalse();
        health.recordFailure("c1", null, false);
        health.recordFailure("c1", null, false);
        assertThat(health.isCooling("c1")).isTrue();
    }

    @Test
    void 并发记失败不丢计数且仪表随冷却到期自动回健康() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(8);
        CountDownLatch start = new CountDownLatch(1);
        List<Future<?>> futures = new ArrayList<>();
        for (int i = 0; i < 64; i++) {
            futures.add(pool.submit(() -> {
                start.await();
                health.recordFailure("c1", null, false);
                return null;
            }));
        }
        start.countDown();
        for (Future<?> future : futures) {
            future.get(30, TimeUnit.SECONDS);
        }
        pool.shutdownNow();
        assertThat(health.isCooling("c1")).isTrue();
        Gauge gauge = registry.find("uwork.gateway.channel_health").tag("channel", "c1").gauge();
        assertThat(gauge).isNotNull();
        assertThat(gauge.value()).isZero();
        // 仪表按需读取：冷却到期后无需再次上报即回 1，不残留过期的 0
        clock.advance(Duration.ofSeconds(61));
        assertThat(gauge.value()).isEqualTo(1.0);
    }

    @Test
    void 模型级冷却不拉低渠道级仪表() {
        health.recordFailure("c1", "m-404", false);
        health.recordFailure("c1", "m-404", false);
        health.recordFailure("c1", "m-404", false);
        assertThat(health.isCooling("c1", "m-404")).isTrue();
        assertThat(registry.find("uwork.gateway.channel_health").tag("channel", "c1").gauge().value())
                .isEqualTo(1.0);
    }

    @Test
    void 探活成功复位后仪表回健康() {
        health.recordFailure("c9", null, true);
        assertThat(registry.find("uwork.gateway.channel_health").tag("channel", "c9").gauge().value()).isZero();
        health.recordSuccess("c9");
        assertThat(registry.find("uwork.gateway.channel_health").tag("channel", "c9").gauge().value())
                .isEqualTo(1.0);
    }
}
