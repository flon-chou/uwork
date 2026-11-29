package com.uwork.server.gateway;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.billing.GuardService;
import com.uwork.server.gateway.AdmissionService.Admission;
import com.uwork.server.gateway.ChannelRepository.ChannelRow;
import com.uwork.server.gateway.ChannelRouter.Candidate;
import com.uwork.server.gateway.ErrorClassifier.Class;
import com.uwork.server.gateway.UpstreamClient.UpstreamResponse;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.http.HttpHeaders;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

class GatewayControllerTest {

    @Test
    void 备渠道混合映射编码失败立即标记不计费并继续后续候选() throws Exception {
        AdmissionService admission = mock(AdmissionService.class);
        ChannelAdapterService adapters = mock(ChannelAdapterService.class);
        ErrorClassifier classifier = mock(ErrorClassifier.class);
        UpstreamClient upstream = mock(UpstreamClient.class);
        GuardService guard = mock(GuardService.class);
        GatewayCodec codec = new GatewayCodec();
        GatewayController controller = new GatewayController(
                admission, null, null, adapters, classifier, codec, upstream, guard, null,
                new UsageNormalizer(), null, null, null);

        ChannelRow first = channel("first");
        ChannelRow broken = channel("broken");
        ChannelRow last = channel("last");
        ParamMapping supported = new ParamMapping(List.of("messages"), null, "openai");
        when(adapters.resolve(first)).thenReturn(config(supported));
        when(adapters.resolve(broken)).thenReturn(config(new ParamMapping(List.of("model"), null, "openai")));
        when(adapters.resolve(last)).thenReturn(config(supported));
        when(admission.decryptKey(any())).thenReturn("sk-test");
        when(admission.recordSwitchAttempt(any(), any(), anyString())).thenReturn(1, 2);
        when(classifier.classify(anyInt(), any())).thenReturn(Class.RETRYABLE);
        UpstreamResponse success = new UpstreamResponse(
                200,
                "application/json",
                new ByteArrayInputStream("{}".getBytes(StandardCharsets.UTF_8)),
                HttpHeaders.of(java.util.Map.of("content-type", List.of("application/json")),
                        (name, value) -> true));
        when(upstream.send(anyString(), anyString(), any(byte[].class), anyBoolean(), anyBoolean(),
                any(Duration.class)))
                .thenThrow(new IOException("first upstream failed"))
                .thenReturn(success);

        Admission adm = new Admission(
                "acct", "dev", "session", "reply", "request", first, "upstream-first", "sk-test",
                false, "deepseek-chat", "account", "acct", null, "digest", "{}");
        List<Candidate> candidates = List.of(
                new Candidate(first, "upstream-first"),
                new Candidate(broken, "upstream-broken"),
                new Candidate(last, "upstream-last"));
        GatewayChatRequest request = codec.decode(
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"
                        .getBytes(StandardCharsets.UTF_8));

        controller.sendWithFailover(adm, candidates, candidate -> codec.encodeUpstream(
                request, adapters.resolve(candidate.channel()).paramMapping(), candidate.upstreamModelId()),
                false);

        verify(admission).markAttemptFailed("request", 0, "IOException", null);
        verify(admission).markAttemptFailed("request", 1, "IllegalArgumentException", null);
        verify(admission, times(2)).recordSwitchAttempt(any(), any(), anyString());
        verify(upstream, times(2)).send(anyString(), anyString(), any(byte[].class), anyBoolean(),
                anyBoolean(), any(Duration.class));
    }

    private static ChannelRow channel(String id) {
        return new ChannelRow(id, id, "deepseek", null, null, new byte[0], "[]", "active",
                null, null, null, null, null);
    }

    private static ChannelRuntimeConfig config(ParamMapping mapping) {
        return new ChannelRuntimeConfig("http://127.0.0.1:9/v1", "openai", 0, 1000, mapping);
    }
}
