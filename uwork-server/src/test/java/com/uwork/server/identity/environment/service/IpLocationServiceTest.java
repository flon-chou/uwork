package com.uwork.server.identity.environment.service;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class IpLocationServiceTest {

    private final IpLocationService service = new IpLocationService();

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
}
