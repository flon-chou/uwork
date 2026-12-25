package com.uwork.server.modelgateway.relay.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.atMost;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.commerce.billing.service.GuardService;
import com.uwork.server.modelgateway.adapter.service.GatewayCodec;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.relay.manager.UpstreamClient.UpstreamResponse;
import com.uwork.server.modelgateway.relay.model.Protocol;
import com.uwork.server.modelgateway.relay.service.AdmissionService;
import com.uwork.server.modelgateway.relay.service.AttemptRunner;
import com.uwork.server.modelgateway.relay.service.ChannelRouter;
import com.uwork.server.modelgateway.relay.service.GatewayAccessLogger;
import com.uwork.server.modelgateway.relay.service.GatewayMetrics;
import com.uwork.server.modelgateway.relay.service.MeteringEndpoint;
import com.uwork.server.modelgateway.relay.service.UsageNormalizer;
import jakarta.servlet.ServletRegistration;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.tomcat.servlet.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServer;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.context.support.AnnotationConfigWebApplicationContext;
import org.springframework.web.servlet.DispatcherServlet;
import org.springframework.web.servlet.config.annotation.EnableWebMvc;

/** 流中守卫观测不阻塞中继读循环：数据库慢时 token 流仍按上游节奏逐帧转出。 */
class GatewayControllerStreamGuardTest {

    private static final int FRAMES = 12;
    private static final long FRAME_INTERVAL_MS = 25;
    private static final long GUARD_OBSERVE_DELAY_MS = 150;
    /** 同步阻塞时 12 帧 × 150ms ≥ 1.8s；异步合流后 ≈ 流时长 0.3s + 收尾冲刷 0.15s。 */
    private static final long MAX_ELAPSED_MS = 1_500;
    private static final String PRICING_SNAPSHOT = """
            {"models":{"m-a":{"rate_version":1,"coefficient":"1","exchange_ratio":"1000",\
            "input_uncached_credits_per_mtok":"1000","output_credits_per_mtok":"1000",\
            "cache_read_credits_per_mtok":"0","cache_write_credits_per_mtok":"0",\
            "thinking_output_credits_per_mtok":null,"min_charge_credits":"0",\
            "provider_price":{"id":"pp-1","rate_version":1,"currency":"USD","price_unit":"每百万tokens",\
            "input_uncached_state":"priced","input_uncached_price":"1","cache_read_state":"priced",\
            "cache_read_price":"0","cache_write_state":"priced","cache_write_price":"0",\
            "output_state":"priced","output_price":"1","thinking_output_price":null},\
            "tiers":[],"time_bands":[]}}}
            """;

    private WebServer server;
    private GuardService guard;
    private MeteringEndpoint metering;
    private List<String> sequence;

    @BeforeEach
    void start() throws InterruptedException {
        ChannelDO channel = mock(ChannelDO.class);
        when(channel.id()).thenReturn("ch-1");
        AdmissionService admission = mock(AdmissionService.class);
        when(admission.admit(eq("t"), eq("reply-1"), eq("req-1"), eq("m-a"), anyString(), eq(true), anyList()))
                .thenReturn(new AdmissionService.Admission("acct", "dev", "sess", "reply-1", "req-1", channel,
                        "up-m", "sk-up", false, "m-a", "user", "acct", "2026-12", "digest", PRICING_SNAPSHOT));
        ChannelRouter router = mock(ChannelRouter.class);
        when(router.route(eq("m-a"), eq(Protocol.OPENAI)))
                .thenReturn(List.of(new ChannelRouter.Candidate(channel, "up-m")));
        AttemptRunner attemptRunner = mock(AttemptRunner.class);
        when(attemptRunner.run(any(), anyList(), any(), eq(true), eq(false),
                eq(com.uwork.server.modelgateway.relay.model.GatewayCallKind.CHAT)))
                .thenReturn(new AttemptRunner.SentAttempt(new UpstreamResponse(200, "text/event-stream",
                        pacedStream(), HttpHeaders.of(Map.of("content-type", List.of("text/event-stream")),
                                (name, value) -> true)), 0, channel));
        sequence = Collections.synchronizedList(new ArrayList<>());
        guard = mock(GuardService.class);
        when(guard.observe(anyString(), anyString(), any())).thenAnswer(invocation -> {
            sequence.add("observe:" + invocation.getArgument(2));
            try {
                Thread.sleep(GUARD_OBSERVE_DELAY_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return null;
        });
        metering = mock(MeteringEndpoint.class);
        doAnswer(invocation -> {
            sequence.add("finished");
            return null;
        }).when(metering).onCallFinished(anyString(), anyInt(), any());
        GatewayController controller = new GatewayController(admission, router, mock(ModelCatalogService.class),
                attemptRunner, new GatewayCodec(), guard, metering,
                new UsageNormalizer(), mock(GatewayAccessLogger.class), mock(GatewayMetrics.class), null,
                com.uwork.server.common.ClockHolder.system());
        server = start(controller);
    }

    @AfterEach
    void stop() {
        server.stop();
    }

    @Test
    void 守卫观测落库慢时中继仍按上游节奏逐帧送达且观测合流() throws Exception {
        HttpRequest request = HttpRequest.newBuilder(
                        URI.create("http://127.0.0.1:" + server.getPort()
                                + "/api/v1/model-gateway/v1/chat/completions"))
                .timeout(Duration.ofSeconds(20))
                .header("Authorization", "Bearer t")
                .header("X-UWork-Reply-Id", "reply-1")
                .header("X-UWork-Request-Id", "req-1")
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(
                        "{\"model\":\"m-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"stream\":true}"))
                .build();
        long startedAt = System.nanoTime();
        HttpResponse<String> response = HttpClient.newHttpClient()
                .send(request, HttpResponse.BodyHandlers.ofString());
        long elapsedMs = (System.nanoTime() - startedAt) / 1_000_000;

        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.body().split("data:", -1)).hasSize(FRAMES + 1);
        assertThat(elapsedMs).as("中继不得被守卫落库按帧阻塞").isLessThan(MAX_ELAPSED_MS);
        ArgumentCaptor<BigDecimal> observed = ArgumentCaptor.forClass(BigDecimal.class);
        verify(guard, atLeastOnce()).observe(eq("reply-1"), eq("req-1"), observed.capture());
        verify(guard, atMost(4)).observe(eq("reply-1"), eq("req-1"), any());
        assertThat(observed.getAllValues()).allMatch(value -> value != null);
        assertThat(observed.getAllValues().get(observed.getAllValues().size() - 1).signum())
                .as("收尾前须同步冲刷最终观测，不得停在 0").isPositive();
        // 观测全部先于调用收尾（flush 位于 metering.onCallFinished 之前），收尾为序列最后一步
        assertThat(sequence).isNotEmpty();
        assertThat(sequence.get(sequence.size() - 1)).isEqualTo("finished");
        assertThat(sequence.subList(0, sequence.size() - 1))
                .allMatch(item -> item.startsWith("observe:"));
        // 流式响应头与 AgentCore 对齐
        assertThat(response.headers().firstValue("X-Accel-Buffering")).hasValue("no");
        assertThat(response.headers().firstValue("Cache-Control").orElse("")).contains("no-cache");
    }

    /** 上游体流：每 FRAME_INTERVAL_MS 一帧（帧体 >512 字符以触发原逐块节流条件）。 */
    private static InputStream pacedStream() {
        String padding = "x".repeat(600);
        return new InputStream() {
            private int sent;

            @Override
            public int read() throws IOException {
                byte[] single = new byte[1];
                int count = read(single, 0, 1);
                return count < 0 ? -1 : single[0] & 0xff;
            }

            @Override
            public int read(byte[] buffer, int offset, int length) throws IOException {
                if (sent >= FRAMES) {
                    return -1;
                }
                try {
                    Thread.sleep(FRAME_INTERVAL_MS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IOException("流被中断", e);
                }
                byte[] frame = ("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\""
                        + padding + "\"}}]}\n\n").getBytes(StandardCharsets.UTF_8);
                System.arraycopy(frame, 0, buffer, offset, frame.length);
                sent++;
                return frame.length;
            }
        };
    }

    private static WebServer start(GatewayController controller) {
        TomcatServletWebServerFactory factory = new TomcatServletWebServerFactory(0);
        WebServer webServer = factory.getWebServer(servletContext -> {
            AnnotationConfigWebApplicationContext mvc = new AnnotationConfigWebApplicationContext();
            mvc.setServletContext(servletContext);
            mvc.register(Mvc.class);
            mvc.addBeanFactoryPostProcessor(beanFactory ->
                    beanFactory.registerSingleton("gatewayController", controller));
            mvc.refresh();
            ServletRegistration.Dynamic registration =
                    servletContext.addServlet("dispatcher", new DispatcherServlet(mvc));
            registration.setLoadOnStartup(1);
            registration.setAsyncSupported(true);
            registration.addMapping("/*");
        });
        webServer.start();
        return webServer;
    }

    @Configuration
    @EnableWebMvc
    static class Mvc {
    }
}
