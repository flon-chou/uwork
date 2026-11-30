package channel.service;

import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.controller.ByokModelsController;
import com.uwork.server.modelgateway.channel.service.ByokProviderPresets;
import com.uwork.server.modelgateway.channel.service.ByokTargetPolicy;
import com.uwork.server.modelgateway.relay.manager.SafeUpstreamHttp;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

class ByokModelsControllerTest {

    @Test
    void 探测成功返回去重后的模型标识() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/models", exchange -> {
            byte[] body = "{\"data\":[{\"id\":\"m-a\"},{\"id\":\"m-b\"},{\"id\":\"m-a\"}]}"
                    .getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("content-type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
        });
        server.start();
        try {
            ByokModelsController controller = controller(new ByokTargetPolicy(true));
            ByokModelsController.ModelsResponse response = controller.probe("Bearer t",
                    new ByokModelsController.ProbeRequest(
                            "http://127.0.0.1:" + server.getAddress().getPort(), "openai", "sk-test"));
            assertThat(response.models()).containsExactly(
                    new ByokModelsController.ModelId("m-a"), new ByokModelsController.ModelId("m-b"));
        } finally {
            server.stop(0);
        }
    }

    @Test
    void 上游不可达时报上游错误并带状态码() {
        ByokModelsController controller = controller(new ByokTargetPolicy(true));
        assertThatThrownBy(() -> controller.probe("Bearer t", new ByokModelsController.ProbeRequest(
                "http://127.0.0.1:9", "openai", "sk-test")))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).extraProperties()).containsKey("http_status"));
    }

    @Test
    void 非法协议返回参数拒绝错误() {
        ByokModelsController controller = controller(new ByokTargetPolicy(true));
        assertThatThrownBy(() -> controller.probe("Bearer t", new ByokModelsController.ProbeRequest(
                "https://api.example.com/v1", "gemini", "sk-test")))
                .isInstanceOfSatisfying(ApiException.class, failure ->
                        assertThat(failure.code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED));
    }

    @Test
    void 供应商预设覆盖首版九个供应商() {
        ByokModelsController controller = controller(new ByokTargetPolicy(false));
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setScheme("https");
        request.setServerName("console.example.com");
        request.setServerPort(443);
        request.setRequestURI("/api/v1/me/byok/providers");
        assertThat(controller.providers("Bearer t", request).providers())
                .extracting(ByokModelsController.ProviderView::provider)
                .containsExactly("dashscope", "deepseek", "moonshot", "zhipu", "minimax",
                        "volcengine", "openai", "openrouter", "anthropic");
    }

    @Test
    void 供应商预设返回品牌图标与密钥入口() {
        ByokModelsController controller = controller(new ByokTargetPolicy(false));
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setScheme("https");
        request.setServerName("console.example.com");
        request.setServerPort(443);
        request.setRequestURI("/api/v1/me/byok/providers");
        assertThat(controller.providers("Bearer t", request).providers())
                .allSatisfy(provider -> {
                    assertThat(provider.icon_url()).isEqualTo(
                            "https://console.example.com/model-icons/" + provider.provider()
                                    + (provider.provider().equals("openai") ? ".png" : ".svg"));
                    assertThat(provider.key_url()).isNotBlank();
                });
    }

    private static ByokModelsController controller(ByokTargetPolicy policy) {
        SessionResolver auth = mock(SessionResolver.class);
        when(auth.resolve(anyString())).thenReturn(new SessionPrincipal("acct", "s", "d", 1));
        tools.jackson.databind.ObjectMapper mapper = new tools.jackson.databind.ObjectMapper();
        return new ByokModelsController(auth, policy, new ChannelAdapterService(mapper),
                new SafeUpstreamHttp(), new ByokProviderPresets(mapper), new ProviderIconService());
    }
}
