package relay.service;

import com.uwork.server.modelgateway.relay.service.GatewayMetrics;
import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;

class GatewayMetricsTest {

    @Test
    void 指标按标签落表且计数累加() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        GatewayMetrics metrics = new GatewayMetrics(registry);

        metrics.recordCall("ended", "openai", true, Duration.ofMillis(120));
        metrics.attempt("failed", "channel-a");
        metrics.attempt("ended", "channel-a");
        metrics.retry();
        metrics.retry();
        metrics.switchChannel();
        metrics.replay();
        metrics.conflict();
        metrics.reject("GATEWAY_PARAM_REJECTED");
        metrics.channelFault("auth");
        metrics.health("channel-a", false);

        assertThat(registry.find("uwork.gateway.call.duration").timer().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.attempt").tag("outcome", "failed").tag("channel", "channel-a").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.retry").counter().count()).isEqualTo(2);
        assertThat(registry.find("uwork.gateway.switch").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.replay").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.conflict").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.reject").tag("code", "GATEWAY_PARAM_REJECTED").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.channel_fault").tag("reason", "auth").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.channel_health").tag("channel", "channel-a").gauge().value()).isZero();
    }

    @Test
    void 健康度仪表按需读取供应器_状态变化无需重复上报() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        GatewayMetrics metrics = new GatewayMetrics(registry);
        AtomicBoolean healthy = new AtomicBoolean(false);

        metrics.health("channel-b", healthy::get);
        Gauge gauge = registry.find("uwork.gateway.channel_health").tag("channel", "channel-b").gauge();

        assertThat(gauge).isNotNull();
        assertThat(gauge.value()).isZero();
        healthy.set(true);
        assertThat(gauge.value()).isEqualTo(1.0);
        // 同渠道再次上报只更新供应器，不产生重复仪表
        metrics.health("channel-b", healthy::get);
        assertThat(registry.find("uwork.gateway.channel_health").meters()).hasSize(1);
    }
}
