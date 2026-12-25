package com.uwork.server.identity.environment.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class IpLocationServiceTest {

    private final IpLocationService service = new IpLocationService();

    private static EgressAddressProbe probeReturning(String answer) {
        return new EgressAddressProbe(
                List.of("https://echo.invalid"), 60_000L, url -> answer, () -> 1_000L);
    }

    @Test
    void 区域串解析为三段并忽略运营商与国家码() {
        Location parsed = IpLocationService.parse("中国|浙江省|杭州市|电信|CN");

        assertThat(parsed).isEqualTo(new Location("中国", "浙江省", "杭州市"));
    }

    @Test
    void 空区域串与全空段解析为不可用() {
        assertThat(IpLocationService.parse(null)).isNull();
        assertThat(IpLocationService.parse("")).isNull();
        assertThat(IpLocationService.parse("||")).isNull();
        assertThat(IpLocationService.parse("中国|浙江省")).isNull();
    }

    @Test
    void 私有回环与运营商级地址一律不解析() {
        assertThat(IpLocationService.isPublic("10.0.0.1")).isFalse();
        assertThat(IpLocationService.isPublic("127.0.0.1")).isFalse();
        assertThat(IpLocationService.isPublic("192.168.1.1")).isFalse();
        assertThat(IpLocationService.isPublic("172.16.0.1")).isFalse();
        assertThat(IpLocationService.isPublic("169.254.1.1")).isFalse();
        assertThat(IpLocationService.isPublic("100.64.0.1")).isFalse();
        assertThat(IpLocationService.isPublic("::1")).isFalse();
        assertThat(IpLocationService.isPublic("fe80::1")).isFalse();
        assertThat(IpLocationService.isPublic("fd00::1")).isFalse();
        assertThat(IpLocationService.isPublic("not-an-ip")).isFalse();
        assertThat(IpLocationService.isPublic(null)).isFalse();
    }

    @Test
    void 公网地址可解析且私有地址解析结果为空() {
        assertThat(IpLocationService.isPublic("8.8.8.8")).isTrue();

        Location resolved = service.resolve("8.8.8.8");

        assertThat(resolved).isNotNull();
        assertThat(resolved.country()).isNotBlank();
        assertThat(service.resolve("192.168.1.1")).isNull();
        assertThat(service.resolve("garbage")).isNull();
    }

    @Test
    void 回环调用方按本机公网出口地址解析() {
        IpLocationService loopback = new IpLocationService(probeReturning("8.8.8.8"));

        Location ipv4Loopback = loopback.resolve("127.0.0.1");
        Location ipv6Loopback = loopback.resolve("::1");

        assertThat(ipv4Loopback).isNotNull();
        assertThat(ipv4Loopback.country()).isNotBlank();
        assertThat(ipv6Loopback).isNotNull();
    }

    @Test
    void 回环回退取不到合法公网地址时不解析() {
        assertThat(new IpLocationService(probeReturning("192.168.1.10")).resolve("127.0.0.1"))
                .isNull();
        assertThat(new IpLocationService(probeReturning("not-an-ip")).resolve("127.0.0.1"))
                .isNull();
        assertThat(new IpLocationService(probeReturning("100.64.0.1")).resolve("::1")).isNull();
    }

    @Test
    void 非回环私网地址不触达回显探测() {
        AtomicInteger calls = new AtomicInteger();
        EgressAddressProbe probe = new EgressAddressProbe(
                List.of("https://echo.invalid"), 60_000L,
                url -> {
                    calls.incrementAndGet();
                    return "8.8.8.8";
                },
                () -> 1_000L);
        IpLocationService nonLoopback = new IpLocationService(probe);

        assertThat(nonLoopback.resolve("192.168.1.1")).isNull();
        assertThat(nonLoopback.resolve("10.0.0.1")).isNull();
        assertThat(nonLoopback.resolve("172.16.0.1")).isNull();
        assertThat(calls.get()).isZero();
    }
}
