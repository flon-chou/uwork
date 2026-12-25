package com.uwork.server.identity.environment.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.identity.environment.service.IpLocationService;
import com.uwork.server.identity.environment.service.Location;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;

class EnvironmentControllerTest {

    private static MockHttpServletRequest request(String remoteAddr) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr(remoteAddr);
        return request;
    }

    @Test
    void 登录态有效时按远端地址返回所在地() {
        SessionResolver auth = mock(SessionResolver.class);
        when(auth.resolve("Bearer t")).thenReturn(new SessionPrincipal("acct", "s", "d", 1));
        IpLocationService locations = mock(IpLocationService.class);
        when(locations.resolve("203.0.113.7")).thenReturn(new Location("中国", "浙江省", "杭州市"));
        EnvironmentController controller = new EnvironmentController(auth, locations);

        Map<String, Object> body = controller.environment("Bearer t", request("203.0.113.7"));

        assertThat(body).containsKey("location");
        assertThat(body.get("location")).isEqualTo(new Location("中国", "浙江省", "杭州市"));
        verify(locations).resolve("203.0.113.7");
    }

    @Test
    void 不可解析时返回空所在地() {
        SessionResolver auth = mock(SessionResolver.class);
        when(auth.resolve(anyString())).thenReturn(new SessionPrincipal("acct", "s", "d", 1));
        IpLocationService locations = mock(IpLocationService.class);
        when(locations.resolve(anyString())).thenReturn(null);
        EnvironmentController controller = new EnvironmentController(auth, locations);

        Map<String, Object> body = controller.environment("Bearer t", request("10.0.0.5"));

        assertThat(body).containsKey("location");
        assertThat(body.get("location")).isNull();
    }

    @Test
    void 登录态无效时抛未授权且不触达解析() {
        SessionResolver auth = mock(SessionResolver.class);
        when(auth.resolve(anyString()))
                .thenThrow(new ApiException("AUTH_INVALID_CREDENTIALS", HttpStatus.UNAUTHORIZED, "登录态无效"));
        IpLocationService locations = mock(IpLocationService.class);
        EnvironmentController controller = new EnvironmentController(auth, locations);

        assertThatThrownBy(() -> controller.environment("Bearer bad", request("203.0.113.7")))
                .isInstanceOf(ApiException.class);
        verify(locations, org.mockito.Mockito.never()).resolve(anyString());
    }
}
