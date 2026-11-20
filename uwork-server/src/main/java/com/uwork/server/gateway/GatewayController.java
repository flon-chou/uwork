package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.billing.GuardService;
import com.uwork.server.billing.UsageObserver;
import com.uwork.server.pricing.dto.DimensionPrices;
import com.uwork.server.gateway.AdmissionService.Admission;
import com.uwork.server.gateway.ChannelRouter.Candidate;
import com.uwork.server.gateway.ErrorClassifier.Class;
import com.uwork.server.gateway.UpstreamClient.UpstreamResponse;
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
    private final MeteringEndpoint metering;

    public GatewayController(
            AdmissionService admission,
            ChannelRouter router,
            ErrorClassifier classifier,
            RetryPolicy retryPolicy,
            GatewayCodec codec,
            UpstreamClient upstream,
            GuardService guard,
            MeteringEndpoint metering) {
        this.admission = admission;
        this.router = router;
        this.classifier = classifier;
        this.retryPolicy = retryPolicy;
        this.codec = codec;
        this.upstream = upstream;
        this.guard = guard;
        this.metering = metering;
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
        // 渠道级参数映射干跑校验（T05：显式 400 先于 admit 的资价校验；只校验不发送）
        var precheckCandidates = router.route(request.model());
        codec.encodeUpstream(
                request, paramMappingOf(precheckCandidates.get(0).channel()),
                precheckCandidates.get(0).upstreamModelId());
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
        SentAttempt sent = sendWithFailover(adm, request, candidates);
        boolean stream = Boolean.TRUE.equals(request.stream());
        String upstreamRequestId =
                sent.response().headers().firstValue("x-request-id").orElse(null);
        metering.onUpstreamAccepted(adm.requestId(), sent.retrySeq(), upstreamRequestId, stream);
        MediaType contentType = stream
                ? MediaType.TEXT_EVENT_STREAM
                : MediaType.parseMediaType(sent.response().contentType());
        StreamingResponseBody body = out -> {
            UsageObserver.RelayResult observed =
                    UsageObserver.relayAndObserve(sent.response().body(), out);
            if (observed.usageJson() == null) {
                // 无最终 usage：按输入与已收输出估算触发停止判定（§5.5.2-4；结束按 unknown 记账）
                guard.observe(
                        adm.replyId(),
                        adm.requestId(),
                        UsageObserver.estimateObservedCredits(
                                rawBodyLength(adm.requestDigest(), rawBody),
                                observed.observedChars(),
                                snapshotPrices(adm.pricingSnapshot()),
                                snapshotCacheInPrompt(adm.pricingSnapshot())));
            }
            metering.onCallFinished(adm.requestId(), sent.retrySeq(), observed.usageJson());
        };
        return ResponseEntity.ok().contentType(contentType).body(body);
    }

    private record SentAttempt(UpstreamResponse response, int retrySeq) {}

    private static int rawBodyLength(String digest, byte[] rawBody) {
        return rawBody == null ? 0 : rawBody.length;
    }

    private static DimensionPrices snapshotPrices(String snapshot) {
        try {
            tools.jackson.databind.JsonNode node = new tools.jackson.databind.ObjectMapper().readTree(snapshot);
            return new DimensionPrices(
                    new java.math.BigDecimal(node.path("input_credits_per_ktok").asText("0")),
                    new java.math.BigDecimal(node.path("output_credits_per_ktok").asText("0")),
                    new java.math.BigDecimal(node.path("cache_read_credits_per_ktok").asText("0")),
                    new java.math.BigDecimal(node.path("cache_write_credits_per_ktok").asText("0")));
        } catch (Exception e) {
            return new DimensionPrices(
                    java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO,
                    java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO);
        }
    }

    private static boolean snapshotCacheInPrompt(String snapshot) {
        try {
            return new tools.jackson.databind.ObjectMapper()
                    .readTree(snapshot).path("cache_in_prompt_tokens").asBoolean(false);
        } catch (Exception e) {
            return false;
        }
    }

    /** 错误分类重试与故障转移（PoC-5 语义）；返回最终成功尝试与其 retry_seq。 */
    private SentAttempt sendWithFailover(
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
                return new SentAttempt(response, retrySeq);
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

    private static byte[] replayMarker(String requestId) {
        return ("{\"request_id\":\"" + requestId + "\",\"status\":\"in_flight\",\"replayed\":true}")
                .getBytes(StandardCharsets.UTF_8);
    }
}
