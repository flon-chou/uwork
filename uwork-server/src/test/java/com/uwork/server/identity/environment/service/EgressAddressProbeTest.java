package com.uwork.server.identity.environment.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class EgressAddressProbeTest {

    @Test
    void 首个合法公网回显地址被采用并缓存() {
        AtomicInteger calls = new AtomicInteger();
        EgressAddressProbe probe = new EgressAddressProbe(
                List.of("https://a.invalid", "https://b.invalid"), 60_000L,
                url -> {
                    calls.incrementAndGet();
                    return "https://a.invalid".equals(url) ? "8.8.8.8" : "1.1.1.1";
                },
                () -> 1_000L);

        assertThat(probe.current()).isEqualTo("8.8.8.8");
        assertThat(probe.current()).isEqualTo("8.8.8.8");
        assertThat(calls.get()).isEqualTo(1);
    }

    @Test
    void 回显返回非公网或非地址时跳过并尝试下一个端点() {
        AtomicInteger calls = new AtomicInteger();
        EgressAddressProbe probe = new EgressAddressProbe(
                List.of("https://a.invalid", "https://b.invalid", "https://c.invalid"), 60_000L,
                url -> switch (calls.incrementAndGet()) {
                    case 1 -> "192.168.1.10";
                    case 2 -> "<html>blocked</html>";
                    default -> "240e:f7:8000::1";
                },
                () -> 1_000L);

        assertThat(probe.current()).isEqualTo("240e:f7:8000::1");
        assertThat(calls.get()).isEqualTo(3);
    }

    @Test
    void 全部端点失败时返回空且不写缓存() {
        AtomicInteger calls = new AtomicInteger();
        EgressAddressProbe probe = new EgressAddressProbe(
                List.of("https://a.invalid"), 60_000L,
                url -> {
                    calls.incrementAndGet();
                    throw new IllegalStateException("boom");
                },
                () -> 1_000L);

        assertThat(probe.current()).isNull();
        assertThat(probe.current()).isNull();
        assertThat(calls.get()).isEqualTo(2);
    }

    @Test
    void 缓存过期后重新探测() {
        long[] now = {1_000L};
        AtomicInteger calls = new AtomicInteger();
        EgressAddressProbe probe = new EgressAddressProbe(
                List.of("https://a.invalid"), 60_000L,
                url -> {
                    calls.incrementAndGet();
                    return calls.get() == 1 ? "8.8.8.8" : "1.1.1.1";
                },
                () -> now[0]);

        assertThat(probe.current()).isEqualTo("8.8.8.8");
        now[0] += 60_000L;
        assertThat(probe.current()).isEqualTo("1.1.1.1");
        assertThat(calls.get()).isEqualTo(2);
    }
}
