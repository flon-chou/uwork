package com.uwork.server.gateway;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.shared.ClockHolder;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;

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
    private final ChannelHealth health = new ChannelHealth(new ClockHolder(clock));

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
}
