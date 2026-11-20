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
    private final com.uwork.server.RecoveryProbeAccessor recoveryProbe;

    public GatewayController(
            AdmissionService admission,
            ChannelRouter router,
            ErrorClassifier classifier,
            RetryPolicy retryPolicy,
            GatewayCodec codec,
            UpstreamClient upstream,
            GuardService guard,
            MeteringEndpoint metering,
            @org.springframework.beans.factory.annotation.Autowired(required = false)
                    com.uwork.server.RecoveryProbeAccessor recoveryProbe) {
        this.admission = admission;
        this.router = router;
        this.classifier = classifier;
        this.retryPolicy = retryPolicy;
        this.codec = codec;
        this.upstream = upstream;
        this.guard = guard;
        this.metering = metering;
        this.recoveryProbe = recoveryProbe;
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
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("ADMITTED_BEFORE_SEND"); // T08 恢复-1 注入点：已准入、未发送
        }

        List<Candidate> candidates = router.route(request.model());
        SentAttempt sent = sendWithFailover(adm, request, candidates);
        boolean stream = Boolean.TRUE.equals(request.stream());
        String upstreamRequestId =
                sent.response().headers().firstValue("x-request-id").orElse(null);
        metering.onUpstreamAccepted(adm.requestId(), sent.retrySeq(), upstreamRequestId, stream);
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("UPSTREAM_ACCEPTED"); // T08 恢复-1 注入点：上游已受理
        }
        MediaType contentType = stream
                ? MediaType.TEXT_EVENT_STREAM
                : MediaType.parseMediaType(sent.response().contentType());
        StreamingResponseBody body = out -> {
            // 尝试子集快照（单模型）——估算/实测观测共用同一冻结价（旧平铺读法对新结构恒得零价）
            com.uwork.server.billing.PricingSnapshot.ModelPriceSet attemptPrice =
                    com.uwork.server.billing.PricingSnapshot
                            .fromJson(adm.pricingSnapshot())
                            .only();
            final long[] lastEstimatedChars = {0};
            try {
                UsageObserver.RelayResult observed = UsageObserver.relayAndObserve(
                        sent.response().body(),
                        out,
                        // T06 守卫-1（F15）：每条 data 帧边界触发流中观测——usage 帧按冻结价实测累计，
                        // 无 usage 帧按已收输出估算（每 512 字符节流），EOF 前即可拒绝后续调用
                        (dataLine, receivedChars) -> {
                            try {
                                java.math.BigDecimal observedCredits;
                                if (dataLine.contains("\"usage\"")) {
                                    observedCredits = measuredObservedCredits(dataLine, attemptPrice);
                                } else {
                                    if (receivedChars - lastEstimatedChars[0] < 512) {
                                        return;
                                    }
                                    lastEstimatedChars[0] = receivedChars;
                                    observedCredits = UsageObserver.estimateObservedCredits(
                                            rawBodyLength(adm.requestDigest(), rawBody),
                                            receivedChars,
                                            attemptPrice.prices(),
                                            attemptPrice.cacheInPromptTokens());
                                }
                                guard.observe(adm.replyId(), adm.requestId(), observedCredits);
                            } catch (Exception e) {
                                // 观测为守卫的尽力路径：失败不中断已获准的在途流；
                                // 最终结算才是收费真源（§5.5.2-3/4）
                            }
                        });
                if (observed.usageJson() == null) {
                    // 无最终 usage：按输入与已收输出估算触发停止判定（§5.5.2-4；结束按 unknown 记账）
                    guard.observe(
                            adm.replyId(),
                            adm.requestId(),
                            UsageObserver.estimateObservedCredits(
                                    rawBodyLength(adm.requestDigest(), rawBody),
                                    observed.observedChars(),
                                    attemptPrice.prices(),
                                    attemptPrice.cacheInPromptTokens()));
                }
                metering.onCallFinished(adm.requestId(), sent.retrySeq(), observed.usageJson());
            } catch (java.io.IOException relayFailure) {
                // T08 恢复-4/5：流中异常（上游断连/体流超时/客户端断开）一律汇入同一持久化收尾——
                // 不让调用悬挂在 streaming 态；失败尝试不计费，成本不混用户消费
                metering.onCallInterrupted(adm.requestId(), sent.retrySeq());
            }
        };
        return ResponseEntity.ok().contentType(contentType).body(body);
    }

    private record SentAttempt(UpstreamResponse response, int retrySeq) {}

    private static int rawBodyLength(String digest, byte[] rawBody) {
        return rawBody == null ? 0 : rawBody.length;
    }

    /** usage 帧实测在途观测（累计 usage × 尝试冻结价；不解析 choices/正文）。 */
    private static java.math.BigDecimal measuredObservedCredits(
            String dataLine, com.uwork.server.billing.PricingSnapshot.ModelPriceSet attemptPrice) {
        try {
            tools.jackson.databind.JsonNode frame =
                    new tools.jackson.databind.ObjectMapper().readTree(dataLine);
            tools.jackson.databind.JsonNode usage = frame.path("usage");
            if (usage.isMissingNode()) {
                usage = frame;
            }
            if (!usage.has("prompt_tokens")) {
                return java.math.BigDecimal.ZERO;
            }
            com.uwork.server.pricing.dto.TokenUsage tokens =
                    new com.uwork.server.pricing.dto.TokenUsage(
                            usage.path("prompt_tokens").asLong(),
                            usage.path("completion_tokens").asLong(),
                            usage.path("prompt_tokens_details").path("cached_tokens").isNumber()
                                    ? usage.path("prompt_tokens_details").path("cached_tokens").asLong()
                                    : null,
                            usage.path("cache_write_tokens").isNumber()
                                    ? usage.path("cache_write_tokens").asLong()
                                    : null);
            return com.uwork.server.pricing.PricingCalculator.rawCredits(
                    tokens, attemptPrice.prices(), java.util.List.of(),
                    attemptPrice.cacheInPromptTokens());
        } catch (Exception e) {
            return java.math.BigDecimal.ZERO;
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
            // 序号分配与落库原子（T06 守卫-4：并发交错以唯一键兜底重取）
            retrySeq = admission.recordSwitchAttempt(
                    adm,
                    candidates.get(candidateIndex).channel(),
                    candidates.get(candidateIndex).upstreamModelId());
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
