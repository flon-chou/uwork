package relay.manager;

import com.uwork.server.modelgateway.relay.manager.Backoff;
import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class BackoffTest {

    @Test
    void 指数退避带抖动且封顶() {
        Backoff backoff = new Backoff(d -> {}, () -> 0.5);
        assertThat(backoff.delayFor(0, null)).isEqualTo(Duration.ofMillis(500));
        assertThat(backoff.delayFor(1, null)).isEqualTo(Duration.ofSeconds(1));
        assertThat(backoff.delayFor(2, null)).isEqualTo(Duration.ofSeconds(2));
        assertThat(backoff.delayFor(3, null)).isEqualTo(Duration.ofSeconds(4));
        assertThat(backoff.delayFor(4, null)).isEqualTo(Duration.ofSeconds(8));
        assertThat(backoff.delayFor(9, null)).isEqualTo(Duration.ofSeconds(8));
    }

    @Test
    void RetryAfter优先不抖动封顶三十秒且非法值回退退避() {
        Backoff backoff = new Backoff(d -> {}, () -> 0.5);
        assertThat(backoff.delayFor(0, "2")).isEqualTo(Duration.ofSeconds(2));
        assertThat(backoff.delayFor(3, "120")).isEqualTo(Duration.ofSeconds(30));
        assertThat(backoff.delayFor(1, "later")).isEqualTo(Duration.ofSeconds(1));
        assertThat(backoff.delayFor(0, "-5")).isEqualTo(Duration.ofMillis(500));
    }

    @Test
    void pause把延迟交给休眠器() throws Exception {
        List<Duration> slept = new ArrayList<>();
        Backoff backoff = new Backoff(slept::add, () -> 0.5);
        backoff.pause(0, null);
        backoff.pause(1, "3");
        assertThat(slept).containsExactly(Duration.ofMillis(500), Duration.ofSeconds(3));
    }

    @Test
    void 抖动落在正负百分之二十内() {
        assertThat(new Backoff(d -> {}, () -> 0.0).delayFor(0, null)).isEqualTo(Duration.ofMillis(400));
        assertThat(new Backoff(d -> {}, () -> 1.0).delayFor(0, null)).isEqualTo(Duration.ofMillis(600));
    }
}
