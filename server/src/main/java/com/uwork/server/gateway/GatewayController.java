package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.billing.GuardService;
import com.uwork.server.gateway.AdmissionService.Admission;
import com.uwork.server.gateway.ChannelRouter.Candidate;
import com.uwork.server.gateway.ErrorClassifier.Class;
import com.uwork.server.gateway.UpstreamClient.UpstreamResponse;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * 网关出口（POST /api/v1/model-gateway/v1/chat/completions；§6.9 登记）。
 * 链路：令牌鉴权→四关联→严格模型（ChannelRouter 候选序）→守卫→admitted 先落库→
 * param_mapping→上游发送→错误分类重试/按权重切换（PoC-5：切换前守卫复检、失败尝试不计费、
 * 每次实际尝试独立 retry_seq、穷尽显式错误）→SSE 逐帧中继（StreamingResponseBody）。
 */
@RestController
public class GatewayController {

    private final AdmissionService admission;
    private final ChannelRouter router;
    private final ErrorClassifier classifier;
    private final RetryPolicy retryPolicy;
    private final GatewayCodec codec;
    private final UpstreamClient upstream;
    private final GuardService guard;

    public GatewayController(
            AdmissionService admission,
            ChannelRouter router,
            ErrorClassifier classifier,
            RetryPolicy retryPolicy,
            GatewayCodec codec,
            UpstreamClient upstream,
            GuardService guard) {
        this.admission = admission;
        this.router = router;
        this.classifier = classifier;
        this.retryPolicy = retryPolicy;
        this.codec = codec;
        this.upstream = upstream;
        this.guard = guard;
    }

    @PostMapping(value = "/api/v1/model-gateway/v1/chat/completions")
    public ResponseEntity<StreamingResponseBody> chat(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "X-UWork-Reply-Id", required = false) String replyId,
            @RequestHeader(value = "X-UWork-Request-Id", required = false) String requestId,
            @RequestBody byte[] rawBody) {
        if (authorization == null || !authorization.startsWith("Bearer ")
                || replyId == null || replyId.isBlank()
                || requestId == null || requestId.isBlank()) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "需要 Bearer 网关令牌与 X-UWork-Reply-Id/X-UWork-Request-Id 头");
        }
        GatewayChatRequest request;
        try {
            request = codec.decode(rawBody);
        } catch (IllegalArgumentException e) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        String digest = GatewayCodec.digestOf(rawBody);
        Admission adm = admission.admit(
                authorization.substring("Bearer ".length()),
                replyId,
                requestId,
                request.model(),
                digest,
                Boolean.TRUE.equals(request.stream()));
        if (adm.replayed()) {
            StreamingResponseBody body = out -> out.write(replayMarker(requestId));
            return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(body);
        }

        List<Candidate> candidates = router.route(request.model());
        UpstreamResponse response = sendWithFailover(adm, request, candidates);
        boolean stream = Boolean.TRUE.equals(request.stream());
        MediaType contentType = stream
                ? MediaType.TEXT_EVENT_STREAM
                : MediaType.parseMediaType(response.contentType());
        StreamingResponseBody body = out -> relay(response.body(), out);
        return ResponseEntity.ok().contentType(contentType).body(body);
    }

    /** 错误分类重试与故障转移（PoC-5 语义）。 */
    private UpstreamResponse sendWithFailover(
            Admission adm, GatewayChatRequest request, List<Candidate> candidates) {
        int candidateIndex = 0;
        int retrySeq = 0;
        int sameChannelRetries = 0;
        while (true) {
            Candidate candidate = candidates.get(candidateIndex);
            byte[] upstreamBody;
            try {
                upstreamBody = codec.encodeUpstream(
                        request, paramMappingOf(candidate.channel()), candidate.upstreamModelId());
            } catch (IllegalArgumentException e) {
                throw new ApiException(
                        ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
            }
            UpstreamResponse response = null;
            Integer failureStatus = null;
            String failureName = null;
            try {
                response = upstream.send(
                        candidate.channel().baseUrl(),
                        admission.decryptKey(candidate.channel()),
                        upstreamBody,
                        Boolean.TRUE.equals(request.stream()));
                if (response.statusCode() < 200 || response.statusCode() >= 300) {
                    failureStatus = response.statusCode();
                    failureName = "HTTP_" + failureStatus;
                }
            } catch (Exception e) {
                failureName = e.getClass().getSimpleName();
            }
            if (failureName == null) {
                return response;
            }
            // 失败尝试：is_billable=0（平台承担，重复用量不重复计费；§5.4.3「重试」行）
            admission.markAttemptFailed(adm.requestId(), retrySeq, failureName, failureStatus);
            Class errorClass = classifier.classify(failureStatus, failureName == null ? null : new Exception());
            if (errorClass == Class.PASS_THROUGH) {
                throw new ApiException(
                                ApiError.GATEWAY_UPSTREAM_ERROR,
                                HttpStatus.BAD_GATEWAY,
                                "上游返回 " + failureStatus + "（" + failureName + "）")
                        .withProperty("http_status", failureStatus == null ? -1 : failureStatus);
            }
            int maxRetries = retryPolicy.maxRetries(candidate.channel().retryPolicyJson());
            if (errorClass == Class.RETRYABLE && sameChannelRetries < maxRetries) {
                sameChannelRetries++;
            } else {
                candidateIndex++;
                sameChannelRetries = 0;
            }
            if (candidateIndex >= candidates.size()) {
                throw new ApiException(
                        ApiError.GATEWAY_CHANNEL_UNAVAILABLE,
                        HttpStatus.SERVICE_UNAVAILABLE,
                        "无可用渠道/切换穷尽（最后一次错误：" + failureName + "）");
            }
            // 切换前重新检查轮次/余额/额度（PoC-5：复检守卫；已停止不得重试，耗尽不切换直接拒）
            guard.admitCall(adm.replyId(), adm.requestId());
            retrySeq = admission.nextRetrySeq(adm.requestId());
            admission.recordSwitchAttempt(
                    adm, candidates.get(candidateIndex).channel(),
                    candidates.get(candidateIndex).upstreamModelId(), retrySeq);
        }
    }

    private Map<String, Object> paramMappingOf(ChannelRepository.ChannelRow channel) {
        try {
            return new tools.jackson.databind.ObjectMapper().readValue(channel.paramMappingJson(), Map.class);
        } catch (Exception e) {
            return Map.of();
        }
    }

    /** SSE 逐帧中继：上游流逐块写出、逐块 flush（不重编码、不缓整段）。 */
    private void relay(InputStream upstreamBody, OutputStream out) throws java.io.IOException {
        try (upstreamBody) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = upstreamBody.read(buffer)) >= 0) {
                out.write(buffer, 0, read);
                out.flush();
            }
        }
    }

    private static byte[] replayMarker(String requestId) {
        return ("{\"request_id\":\"" + requestId + "\",\"status\":\"in_flight\",\"replayed\":true}")
                .getBytes(StandardCharsets.UTF_8);
    }
}
