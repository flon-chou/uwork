package relay.controller;

import com.uwork.server.modelgateway.relay.model.ByokCallDO;
import com.uwork.server.modelgateway.relay.model.ByokCallPriorDO;
import com.uwork.server.modelgateway.adapter.service.ByokGatewayCodec;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.GatewayCodec;
import com.uwork.server.modelgateway.channel.service.ByokTargetPolicy;
import com.uwork.server.modelgateway.relay.controller.ByokGatewayController;
import com.uwork.server.modelgateway.relay.service.ByokCallService;
import com.uwork.server.modelgateway.relay.manager.UpstreamClient;
import com.uwork.server.modelgateway.relay.service.ErrorClassifier;
import com.uwork.server.identity.device.service.GatewayTokenAuthenticator;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.modelgateway.relay.manager.UpstreamClient.UpstreamResponse;
import jakarta.servlet.http.HttpServletRequest;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.http.HttpHeaders;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.context.request.async.AsyncWebRequest;
import org.springframework.web.context.request.async.WebAsyncUtils;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

class ByokGatewayControllerTest {

    @Test
    void 缺少BYOK头返回四百() {
        ByokGatewayController controller = controller(mock(UpstreamClient.class));
        assertThatThrownBy(() -> controller.chat("Bearer t", null, "reply", "req", null, "k",
                "{\"model\":\"m\"}".getBytes(StandardCharsets.UTF_8), servletRequest()))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED));
    }

    @Test
    void 默认策略拒绝本机地址且不触达上游与仓储() {
        UpstreamClient upstream = mock(UpstreamClient.class);
        ByokCallService calls = mock(ByokCallService.class);
        ByokGatewayController controller = controller(upstream, calls);
        assertThatThrownBy(() -> controller.chat("Bearer t", null, "reply", "req",
                "http://127.0.0.1:9/v1", "sk-user",
                "{\"model\":\"m-a\",\"messages\":[]}".getBytes(StandardCharsets.UTF_8), servletRequest()))
                .isInstanceOfSatisfying(ApiException.class, failure ->
                        assertThat(failure.code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED));
        verifyNoInteractions(upstream, calls);
    }

    @Test
    void 上游成功则中继正文并以归一用量收尾() throws Exception {
        UpstreamClient upstream = mock(UpstreamClient.class);
        when(upstream.send(anyString(), eq("sk-user"), any(byte[].class), eq(true), eq(false),
                any(Duration.class), eq(true)))
                .thenReturn(new UpstreamResponse(200, "text/event-stream",
                        new ByteArrayInputStream("data: {\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":6}}\n\n"
                                .getBytes(StandardCharsets.UTF_8)),
                        HttpHeaders.of(Map.of("content-type", List.of("text/event-stream")), (n, v) -> true)));
        ByokCallService calls = mock(ByokCallService.class);
        when(calls.findByRequestId("req")).thenReturn(Optional.empty());
        ArgumentCaptor<String> usage = ArgumentCaptor.forClass(String.class);
        ByokGatewayController controller = controller(upstream, calls);

        ResponseEntity<StreamingResponseBody> response = controller.chat("Bearer t", null, "reply", "req",
                "https://api.example.com/v1", "sk-user",
                "{\"model\":\"m-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"stream\":true}"
                        .getBytes(StandardCharsets.UTF_8), servletRequest());

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        response.getBody().writeTo(out);
        assertThat(out.toString(StandardCharsets.UTF_8)).contains("prompt_tokens");
        verify(calls).finish(eq("req"), eq(0), usage.capture());
        assertThat(usage.getValue()).contains("\"prompt_tokens\":5");
    }

    @Test
    void 临时上游失败后重试成功并按第二次尝试收尾() throws Exception {
        UpstreamClient upstream = mock(UpstreamClient.class);
        when(upstream.send(anyString(), eq("sk-user"), any(byte[].class), eq(false), eq(false),
                any(Duration.class), eq(true)))
                .thenThrow(new IOException("temporary"))
                .thenReturn(new UpstreamResponse(200, "application/json",
                        new ByteArrayInputStream("{\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":8}}"
                                .getBytes(StandardCharsets.UTF_8)),
                        HttpHeaders.of(Map.of("content-type", List.of("application/json")), (n, v) -> true)));
        ByokCallService calls = mock(ByokCallService.class);
        when(calls.findByRequestId("req-retry")).thenReturn(Optional.empty());
        ByokGatewayController controller = controller(upstream, calls, new ErrorClassifier());

        ResponseEntity<StreamingResponseBody> response = controller.chat("Bearer t", null, "reply", "req-retry",
                "https://api.example.com/v1", "sk-user",
                "{\"model\":\"m-a\",\"messages\":[]}".getBytes(StandardCharsets.UTF_8), servletRequest());
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        response.getBody().writeTo(out);

        assertThat(out.toString(StandardCharsets.UTF_8)).contains("completion_tokens");
        verify(upstream, times(2)).send(anyString(), eq("sk-user"), any(byte[].class), eq(false),
                eq(false), any(Duration.class), eq(true));
        verify(calls).markFailed("req-retry", 0, "IOException", null);
        verify(calls).finish(eq("req-retry"), eq(1), anyString());
    }

    @Test
    void 并发同请求落库冲突时回放在途标记() throws Exception {
        UpstreamClient upstream = mock(UpstreamClient.class);
        ByokCallService calls = mock(ByokCallService.class);
        java.util.concurrent.atomic.AtomicReference<String> insertedDigest =
                new java.util.concurrent.atomic.AtomicReference<>();
        when(calls.findByRequestId("req-race")).thenAnswer(invocation -> {
            String digest = insertedDigest.get();
            return digest == null
                    ? Optional.empty()
                    : Optional.of(new ByokCallPriorDO(digest, "acct", "reply"));
        });
        when(calls.insertAttempt(any(ByokCallDO.class), eq(0))).thenAnswer(invocation -> {
            insertedDigest.set(invocation.getArgument(0, ByokCallDO.class).digest());
            throw new DuplicateKeyException("duplicate request");
        });
        ByokGatewayController controller = controller(upstream, calls);

        assertThatThrownBy(() -> controller.chat("Bearer t", null, "reply", "req-race",
                "https://api.example.com/v1", "sk-user",
                "{\"model\":\"m-a\",\"messages\":[]}".getBytes(StandardCharsets.UTF_8), servletRequest()))
                .isInstanceOfSatisfying(ApiException.class, failure -> {
                    assertThat(failure.code()).isEqualTo("BILLING_CALL_REPLAYED");
                    assertThat(failure.status()).isEqualTo(HttpStatus.CONFLICT);
                });
        verifyNoInteractions(upstream);
    }

    @Test
    void 同请求号异摘要返回四零九() {
        ByokCallService calls = mock(ByokCallService.class);
        when(calls.findByRequestId("req")).thenReturn(Optional.of(new ByokCallPriorDO("other", "acct", "reply")));
        ByokGatewayController controller = controller(mock(UpstreamClient.class), calls);
        assertThatThrownBy(() -> controller.chat("Bearer t", null, "reply", "req",
                "https://api.example.com/v1", "sk-user",
                "{\"model\":\"m-a\",\"messages\":[]}".getBytes(StandardCharsets.UTF_8), servletRequest()))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code()).isEqualTo(ApiError.BILLING_CALL_CONFLICT));
    }

    @Test
    void 流式出口不套用容器异步超时() throws Exception {
        UpstreamClient upstream = mock(UpstreamClient.class);
        when(upstream.send(anyString(), eq("sk-user"), any(byte[].class), eq(true), eq(false),
                any(Duration.class), eq(true)))
                .thenReturn(new UpstreamResponse(200, "text/event-stream",
                        new ByteArrayInputStream("data: [DONE]\n\n".getBytes(StandardCharsets.UTF_8)),
                        HttpHeaders.of(Map.of("content-type", List.of("text/event-stream")), (n, v) -> true)));
        ByokCallService calls = mock(ByokCallService.class);
        when(calls.findByRequestId("req-lifetime")).thenReturn(Optional.empty());
        AsyncWebRequest asyncWebRequest = mock(AsyncWebRequest.class);
        HttpServletRequest servletRequest = servletRequest();
        WebAsyncUtils.getAsyncManager(servletRequest).setAsyncWebRequest(asyncWebRequest);

        controller(upstream, calls).chat("Bearer t", null, "reply", "req-lifetime",
                "https://api.example.com/v1", "sk-user",
                "{\"model\":\"m-a\",\"messages\":[],\"stream\":true}".getBytes(StandardCharsets.UTF_8),
                servletRequest);

        verify(asyncWebRequest).setTimeout(-1L);
    }

    /** 处理器调用前的请求态：MVC 适配器已为本次请求挂好异步请求对象。 */
    private static HttpServletRequest servletRequest() {
        MockHttpServletRequest request = new MockHttpServletRequest();
        WebAsyncUtils.getAsyncManager(request).setAsyncWebRequest(mock(AsyncWebRequest.class));
        return request;
    }

    private static ByokGatewayController controller(UpstreamClient upstream) {
        return controller(upstream, mock(ByokCallService.class));
    }

    private static ByokGatewayController controller(UpstreamClient upstream, ByokCallService calls) {
        return controller(upstream, calls, mock(ErrorClassifier.class));
    }

    private static ByokGatewayController controller(
            UpstreamClient upstream, ByokCallService calls, ErrorClassifier classifier) {
        GatewayTokenAuthenticator tokens = mock(GatewayTokenAuthenticator.class);
        when(tokens.authenticate("t")).thenReturn(new GatewayTokenAuthenticator.Device("acct", "dev"));
        tools.jackson.databind.ObjectMapper mapper = new tools.jackson.databind.ObjectMapper();
        return new ByokGatewayController(tokens, new ByokTargetPolicy(false), calls,
                new ChannelAdapterService(mapper), classifier, new GatewayCodec(), upstream,
                new ByokGatewayCodec());
    }
}
