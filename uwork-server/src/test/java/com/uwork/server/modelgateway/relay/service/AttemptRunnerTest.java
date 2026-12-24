package relay.service;

import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.channel.service.ChannelHealth;
import com.uwork.server.modelgateway.relay.model.GatewayCallKind;
import com.uwork.server.modelgateway.relay.manager.Backoff;
import com.uwork.server.modelgateway.relay.manager.UpstreamClient;
import com.uwork.server.modelgateway.relay.service.AdmissionService;
import com.uwork.server.modelgateway.relay.service.AttemptRunner;
import com.uwork.server.modelgateway.relay.service.ChannelRouter;
import com.uwork.server.modelgateway.relay.service.FailureClassifier;
import com.uwork.server.modelgateway.relay.service.GatewayMetrics;
import com.uwork.server.common.ClockHolder;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.common.ApiError;
import com.uwork.server.platform.audit.service.AuditService;
import com.uwork.server.commerce.billing.service.GuardService;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

/** 候选尝试环（软件设计 §5 失败处置矩阵、§6.5.5 候选与切换）：每个动作至少一例。 */
class AttemptRunnerTest {

    private static final java.net.http.HttpHeaders NO_HEADERS = java.net.http.HttpHeaders.of(Map.of(), (a, b) -> true);

    private AdmissionService admission = mock(AdmissionService.class);
    private ChannelAdapterService adapters = mock(ChannelAdapterService.class);
    private UpstreamClient upstream = mock(UpstreamClient.class);
    private GuardService guard = mock(GuardService.class);
    private AuditService audit = mock(AuditService.class);
    private GatewayMetrics metrics = mock(GatewayMetrics.class);
    private ChannelHealth health = new ChannelHealth(
            new ClockHolder(Clock.systemUTC()), metrics);
    private List<Duration> slept = new ArrayList<>();
    private AttemptRunner runner = new AttemptRunner(admission, adapters, new FailureClassifier(),
            new Backoff(slept::add, () -> 0.5), health, upstream, guard, audit, metrics);
    private AdmissionService.Admission adm;

    @BeforeEach
    void setup() {
        adm = new AdmissionService.Admission("acct", "dev", "sess", "reply-1", "req-1", null, "up-m", "key",
                false, "deepseek-chat", "account", "acct", null, "digest", "{}");
        when(admission.recordSwitchAttempt(any(), any(), anyString())).thenReturn(1, 2, 3, 4);
        when(admission.decryptKey(any())).thenReturn("sk-it");
        when(adapters.resolve(any()))
                .thenReturn(new ChannelRuntimeConfig("https://up.invalid/v1", "openai", 1, 120_000));
    }

    @Test
    void 嵌入出口尝试环走嵌入发送且失败矩阵复用() throws Exception {
        ChannelDO channel = channel("a");
        when(upstream.sendEmbeddings(anyString(), anyString(), any(), any())).thenReturn(ok());
        AttemptRunner.SentAttempt sent = runner.run(adm,
                List.of(new ChannelRouter.Candidate(channel, "up-m")),
                c -> "{\"input\":\"hi\"}".getBytes(StandardCharsets.UTF_8), false, false,
                GatewayCallKind.EMBEDDING);
        assertThat(sent.channel().id()).isEqualTo("a");
        verify(upstream).sendEmbeddings(eq("https://up.invalid/v1"), eq("sk-it"),
                eq("{\"input\":\"hi\"}".getBytes(StandardCharsets.UTF_8)), any());
        verify(upstream, never()).send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any());
    }

    @Test
    void 编码失败立即标记不计费并切到下一候选() throws Exception {
        ChannelDO first = channel("first");
        ChannelDO second = channel("second");
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any())).thenReturn(ok());
        AttemptRunner.SentAttempt sent = runner.run(adm,
                List.of(new ChannelRouter.Candidate(first, "up-m"), new ChannelRouter.Candidate(second, "up-m")),
                c -> "first".equals(c.channel().id()) ? throwEncode() : "{}".getBytes(StandardCharsets.UTF_8),
                true, false, GatewayCallKind.CHAT);
        assertThat(sent.channel().id()).isEqualTo("second");
        verify(admission).markAttemptFailed(eq("req-1"), eq(0), eq("ENCODE"), eq(null));
        verify(metrics).attempt("failed", "first");
        verify(metrics).switchChannel();
        // 切换前守卫复检不变（PoC-5）：编码失败没有上游调用，但切换本身仍受轮次/余额约束
        verify(guard).admitCall("reply-1", "req-1");
    }

    @Test
    void 全部候选编码失败按候选穷尽返回且带尝试元数据() throws Exception {
        assertThatThrownBy(() -> runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m")),
                c -> throwEncode(), false, false, GatewayCallKind.CHAT))
                .isInstanceOf(AttemptRunner.Failure.class)
                .satisfies(e -> {
                    AttemptRunner.Failure failure = (AttemptRunner.Failure) e;
                    assertThat(failure.code()).isEqualTo(ApiError.GATEWAY_CHANNEL_UNAVAILABLE);
                    assertThat(failure.attempts()).isEqualTo(1);
                    assertThat(failure.lastChannelId()).isEqualTo("a");
                    // 候选穷尽不附 http_status：没有发生上游调用
                    assertThat(failure.extraProperties()).doesNotContainKey("http_status");
                });
        verify(guard, never()).admitCall(anyString(), anyString());
    }

    @Test
    void 重排目标地址不支持时显式失败且不按网络错误重试() throws Exception {
        when(adapters.resolve(any()))
                .thenReturn(new ChannelRuntimeConfig("https://up.invalid/v1", "openai", 1, 120_000, null));
        assertThatThrownBy(() -> runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m")),
                c -> "{}".getBytes(StandardCharsets.UTF_8), false, false, GatewayCallKind.RERANK))
                .isInstanceOf(AttemptRunner.Failure.class)
                .satisfies(e -> assertThat(((AttemptRunner.Failure) e).code())
                        .isEqualTo(ApiError.GATEWAY_CHANNEL_UNAVAILABLE));
        verify(upstream, never()).sendRerank(anyString(), anyString(), any(), any());
        verify(upstream, never()).send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any());
        assertThat(slept).isEmpty();
    }

    @Test
    void 重排调用走sendRerank目标地址() throws Exception {
        when(adapters.resolve(any())).thenReturn(new ChannelRuntimeConfig(
                "https://up.invalid/v1", "openai", 1, 120_000, "https://up.invalid/v1/reranks"));
        when(upstream.sendRerank(anyString(), anyString(), any(), any())).thenReturn(ok());
        AttemptRunner.SentAttempt sent = runner.run(adm,
                List.of(new ChannelRouter.Candidate(channel("a"), "up-m")),
                c -> "{}".getBytes(StandardCharsets.UTF_8), false, false, GatewayCallKind.RERANK);
        assertThat(sent.channel().id()).isEqualTo("a");
        verify(upstream).sendRerank(eq("https://up.invalid/v1/reranks"), eq("sk-it"),
                eq("{}".getBytes(StandardCharsets.UTF_8)), any());
        verify(upstream, never()).send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any());
    }

    @Test
    void 上游401冷却渠道写审计并切换() throws Exception {
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenReturn(fail(401, "{\"error\":{\"message\":\"bad key\"}}", Map.of()))
                .thenReturn(ok());
        AttemptRunner.SentAttempt sent = runner.run(adm,
                List.of(new ChannelRouter.Candidate(channel("a"), "up-m"), new ChannelRouter.Candidate(channel("b"), "up-m")),
                c -> "{}".getBytes(StandardCharsets.UTF_8), false, false, GatewayCallKind.CHAT);
        assertThat(sent.channel().id()).isEqualTo("b");
        assertThat(health.isCooling("a")).isTrue();
        verify(audit).appendSystem(eq("gateway"), eq("gateway.channel_fault"), eq("model_channel"), eq("a"), any(), any());
        verify(metrics).channelFault("auth");
        verify(guard).admitCall("reply-1", "req-1");
    }

    @Test
    void 渠道类故障不读错误体_错误体停滞不拖慢切换() throws Exception {
        int[] reads = {0};
        InputStream counting = new ByteArrayInputStream("{}".getBytes(StandardCharsets.UTF_8)) {
            @Override
            public synchronized int read(byte[] b, int off, int len) {
                reads[0]++;
                return super.read(b, off, len);
            }

            @Override
            public synchronized int read() {
                reads[0]++;
                return super.read();
            }
        };
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenReturn(new UpstreamClient.UpstreamResponse(401, "application/json", counting, NO_HEADERS))
                .thenReturn(ok());
        AttemptRunner.SentAttempt sent = runner.run(adm,
                List.of(new ChannelRouter.Candidate(channel("a"), "up-m"), new ChannelRouter.Candidate(channel("b"), "up-m")),
                c -> "{}".getBytes(StandardCharsets.UTF_8), false, false, GatewayCallKind.CHAT);
        // 非用户参数错误不读错误体：上游发了错误头后错误体停滞，也不被拖到空闲超时才切换
        assertThat(sent.channel().id()).isEqualTo("b");
        assertThat(reads[0]).isZero();
        assertThat(slept).isEmpty();
    }

    @Test
    void 上游429按RetryAfter退避后同渠道重试() throws Exception {
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenReturn(fail(429, "{}", Map.of("retry-after", List.of("2"))))
                .thenReturn(ok());
        runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m")), c -> "{}".getBytes(StandardCharsets.UTF_8), false, false, GatewayCallKind.CHAT);
        assertThat(slept).containsExactly(Duration.ofSeconds(2));
        verify(metrics).retry();
    }

    @Test
    void 上游400返回用户参数错误_摘要只取首行截两百字_带尝试元数据() throws Exception {
        String firstLine = "a".repeat(260);
        String body = "{\"error\":{\"message\":\"" + firstLine + "\\n第二行不得出现\"}}";
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenReturn(fail(400, body, Map.of()));
        assertThatThrownBy(() -> runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m")),
                c -> "{}".getBytes(StandardCharsets.UTF_8), false, false, GatewayCallKind.CHAT))
                .isInstanceOf(AttemptRunner.Failure.class)
                .satisfies(e -> {
                    AttemptRunner.Failure failure = (AttemptRunner.Failure) e;
                    assertThat(failure.code()).isEqualTo(ApiError.GATEWAY_UPSTREAM_REJECTED);
                    assertThat(failure.status()).isEqualTo(HttpStatus.BAD_REQUEST);
                    String brief = failure.getMessage().substring("上游拒绝了请求：".length());
                    assertThat(brief).doesNotContain("第二行不得出现").hasSize(200);
                    assertThat(failure.extraProperties()).containsEntry("http_status", 400);
                    assertThat(failure.attempts()).isEqualTo(1);
                    assertThat(failure.lastChannelId()).isEqualTo("a");
                });
        // 不重试不切换：上游只被调用一次，健康度不动
        verify(upstream).send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any());
        assertThat(slept).isEmpty();
        assertThat(health.isCooling("a")).isFalse();
    }

    @Test
    void 全部候选404返回模型不存在() throws Exception {
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenReturn(fail(404, "{}", Map.of()));
        assertThatThrownBy(() -> runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m")), c -> "{}".getBytes(StandardCharsets.UTF_8), false, false, GatewayCallKind.CHAT))
                .isInstanceOf(AttemptRunner.Failure.class)
                .satisfies(e -> assertThat(((AttemptRunner.Failure) e).code()).isEqualTo(ApiError.GATEWAY_MODEL_NOT_FOUND));
        verify(metrics).channelFault("model");
    }

    @Test
    void 中断不当作网络失败_恢复中断标记直接上抛() throws Exception {
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenThrow(new InterruptedException("shutdown"));
        try {
            assertThatThrownBy(() -> runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m")),
                    c -> "{}".getBytes(StandardCharsets.UTF_8), false, false, GatewayCallKind.CHAT))
                    .isInstanceOf(InterruptedException.class);
            assertThat(Thread.currentThread().isInterrupted()).isTrue();
        } finally {
            Thread.interrupted(); // 清除标记，避免污染后续用例
        }
        verify(admission, never()).markAttemptFailed(anyString(), anyInt(), anyString(), any());
        assertThat(slept).isEmpty();
    }

    private static byte[] throwEncode() {
        throw new IllegalArgumentException("字段未登记");
    }

    private static ChannelDO channel(String id) {
        // record 是 final 类：Spring Boot 4 自带的 Mockito 内联 mock maker 可直接 mock
        ChannelDO row = mock(ChannelDO.class);
        when(row.id()).thenReturn(id);
        return row;
    }

    private static UpstreamClient.UpstreamResponse ok() {
        return new UpstreamClient.UpstreamResponse(200, "application/json",
                new ByteArrayInputStream("{}".getBytes(StandardCharsets.UTF_8)), NO_HEADERS);
    }

    private static UpstreamClient.UpstreamResponse fail(int status, String body, Map<String, List<String>> headers) {
        return new UpstreamClient.UpstreamResponse(status, "application/json",
                new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)),
                java.net.http.HttpHeaders.of(headers, (a, b) -> true));
    }
}
