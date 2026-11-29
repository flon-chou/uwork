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
import java.time.Duration;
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
 * 网关出口（§6.9 登记）：OpenAI 编解码 POST /api/v1/model-gateway/v1/chat/completions
 * ＋Anthropic 编解码 POST /api/v1/model-gateway/anthropic/v1/messages（2026-11-22 用户裁定
 * 网关兼容 Anthropic 协议；官方 Anthropic 协议类直指后者，鉴权双头 x-api-key 优先/回落
 * Authorization Bearer——钉版 anthropic SDK 的 api_key 实发 Bearer）。
 * 链路：令牌鉴权→四关联→严格模型（ChannelRouter 候选序）→守卫→admitted 先落库→
 * 适配器参数映射→上游发送→错误分类重试/等权候选快照切换（PoC-5：切换前守卫复检、失败尝试不计费、
 * 每次实际尝试独立 retry_seq、穷尽显式错误）→SSE 逐帧中继（StreamingResponseBody）。
 * 两口共用同一准入/守卫/结算链；协议差异收敛在解码、上游编码/发送与用量帧归并三个分支点。
 */
@RestController
public class GatewayController {

    private final AdmissionService admission;
    private final ChannelRouter router;
    private final ModelAdapterService models;
    private final ChannelAdapterService adapters;
    private final ErrorClassifier classifier;
    private final GatewayCodec codec;
    private final UpstreamClient upstream;
    private final GuardService guard;
    private final MeteringEndpoint metering;
    private final UsageNormalizer usageNormalizer;
    private final GatewayAccessLogger accessLog;
    private final GatewayMetrics metrics;
    private final com.uwork.server.RecoveryProbeAccessor recoveryProbe;

    public GatewayController(
            AdmissionService admission,
            ChannelRouter router,
            ModelAdapterService models,
            ChannelAdapterService adapters,
            ErrorClassifier classifier,
            GatewayCodec codec,
            UpstreamClient upstream,
            GuardService guard,
            MeteringEndpoint metering,
            UsageNormalizer usageNormalizer,
            GatewayAccessLogger accessLog,
            GatewayMetrics metrics,
            @org.springframework.beans.factory.annotation.Autowired(required = false)
                    com.uwork.server.RecoveryProbeAccessor recoveryProbe) {
        this.admission = admission;
        this.router = router;
        this.models = models;
        this.adapters = adapters;
        this.classifier = classifier;
        this.codec = codec;
        this.upstream = upstream;
        this.guard = guard;
        this.metering = metering;
        this.usageNormalizer = usageNormalizer;
        this.accessLog = accessLog;
        this.metrics = metrics;
        this.recoveryProbe = recoveryProbe;
    }

    @PostMapping(value = "/api/v1/model-gateway/v1/chat/completions")
    public ResponseEntity<StreamingResponseBody> chat(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "X-UWork-Reply-Id", required = false) String replyId,
            @RequestHeader(value = "X-UWork-Request-Id", required = false) String requestId,
            @RequestBody byte[] rawBody) {
        if (authorization == null || !authorization.startsWith("Bearer ")) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "需要 Bearer 网关令牌与 X-UWork-Reply-Id/X-UWork-Request-Id 头");
        }
        return serve(authorization.substring("Bearer ".length()), replyId, requestId, rawBody, false);
    }

    /** Anthropic 出口（§6.9 2026-11-22）：官方 Anthropic 协议类直指此端点。
     * 鉴权双头兼容（Anthropic 官方 API 语义）：x-api-key 优先，回落 Authorization: Bearer
     * ——钉版 anthropic SDK 的 api_key 实发 Authorization Bearer（_api_key_auth）。 */
    @PostMapping(value = "/api/v1/model-gateway/anthropic/v1/messages")
    public ResponseEntity<StreamingResponseBody> messages(
            @RequestHeader(value = "x-api-key", required = false) String apiKey,
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "X-UWork-Reply-Id", required = false) String replyId,
            @RequestHeader(value = "X-UWork-Request-Id", required = false) String requestId,
            @RequestBody byte[] rawBody) {
        String token = null;
        if (apiKey != null && !apiKey.isBlank()) {
            token = apiKey;
        } else if (authorization != null && authorization.startsWith("Bearer ")) {
            token = authorization.substring("Bearer ".length());
        }
        if (token == null) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "需要 x-api-key 或 Authorization Bearer 网关令牌与 X-UWork-Reply-Id/X-UWork-Request-Id 头");
        }
        return serve(token, replyId, requestId, rawBody, true);
    }

    /** 两口共用主链：解码→干跑（含协议一致性）→准入→故障转移发送→逐帧中继观测→结算收尾。 */
    private ResponseEntity<StreamingResponseBody> serve(
            String token, String replyId, String requestId, byte[] rawBody, boolean anthropic) {
        long startedAt = System.nanoTime();
        if (replyId == null || replyId.isBlank() || requestId == null || requestId.isBlank()) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "需要网关令牌与 X-UWork-Reply-Id/X-UWork-Request-Id 头");
        }
        GatewayChatRequest openaiRequest = null;
        AnthropicMessagesRequest anthropicRequest = null;
        try {
            if (anthropic) {
                anthropicRequest = codec.decodeAnthropic(rawBody);
            } else {
                openaiRequest = codec.decode(rawBody);
            }
        } catch (IllegalArgumentException e) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        String model = anthropic ? anthropicRequest.model() : openaiRequest.model();
        boolean stream = Boolean.TRUE.equals(anthropic ? anthropicRequest.stream() : openaiRequest.stream());
        String digest = GatewayCodec.digestOf(rawBody);
        String requiredProtocol = anthropic ? ParamMapping.ANTHROPIC : ParamMapping.OPENAI;
        models.requireGatewayReady(model);
        List<Candidate> candidates = router.route(model, requiredProtocol);
        Candidate first = candidates.get(0);
        ChannelRuntimeConfig firstConfig = adapters.resolve(first.channel());
        if (anthropic) {
            codec.encodeAnthropicUpstream(
                    anthropicRequest, firstConfig.paramMapping(), first.upstreamModelId());
        } else {
            codec.encodeUpstream(openaiRequest, firstConfig.paramMapping(), first.upstreamModelId());
        }
        Admission adm = admission.admit(token, replyId, requestId, model, digest, stream, candidates);
        if (adm.replayed()) {
            StreamingResponseBody body = out -> out.write(replayMarker(requestId));
            return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(body);
        }
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("ADMITTED_BEFORE_SEND"); // T08 恢复-1 注入点：已准入、未发送
        }

        final GatewayChatRequest openaiReq = openaiRequest;
        final AnthropicMessagesRequest anthropicReq = anthropicRequest;
        java.util.function.Function<Candidate, byte[]> encodeCandidate = anthropic
                ? candidate -> codec.encodeAnthropicUpstream(
                        anthropicReq,
                        adapters.resolve(candidate.channel()).paramMapping(),
                        candidate.upstreamModelId())
                : candidate -> codec.encodeUpstream(
                        openaiReq,
                        adapters.resolve(candidate.channel()).paramMapping(),
                        candidate.upstreamModelId());
        SentAttempt sent = sendWithFailover(adm, candidates, encodeCandidate, stream);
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
            // Anthropic 用量分帧（message_start 持 input/message_delta 持 output）经累积器归一；
            // OpenAI usage 帧为完整对象直接实测（§5.5.2-3/4；§6.9 用量映射）
            AnthropicUsageAccumulator anthropicUsage =
                    anthropic ? new AnthropicUsageAccumulator() : null;
            try {
                UsageObserver.RelayResult observed = UsageObserver.relayAndObserve(
                        sent.response().body(),
                        out,
                        // T06 守卫-1（F15）：每条 data 帧边界触发流中观测——usage 帧按冻结价实测累计，
                        // 无 usage 帧按已收输出估算（每 512 字符节流），EOF 前即可拒绝后续调用
                        (dataLine, receivedChars) -> {
                            try {
                                java.math.BigDecimal observedCredits;
                                if (anthropicUsage != null) {
                                    anthropicUsage.onDataFrame(dataLine);
                                    NormalizedUsage partial = anthropicUsage.current();
                                    if (partial != null && partial.measured()) {
                                        observedCredits = usageNormalizer.credits(partial, attemptPrice.prices(),
                                                attemptPrice.cacheInPromptTokens());
                                    } else if (receivedChars - lastEstimatedChars[0] < 512) {
                                        return;
                                    } else {
                                        lastEstimatedChars[0] = receivedChars;
                                        observedCredits = UsageObserver.estimateObservedCredits(
                                                rawBodyLength(adm.requestDigest(), rawBody),
                                                receivedChars,
                                                attemptPrice.prices(),
                                                attemptPrice.cacheInPromptTokens());
                                    }
                                } else if (dataLine.contains("\"usage\"")) {
                                    observedCredits = usageNormalizer.observeCredits(dataLine, attemptPrice.prices(),
                                            attemptPrice.cacheInPromptTokens());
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
                String finalUsage = observed.usageJson();
                if (anthropicUsage != null) {
                    if (!anthropicUsage.hasUsage() && finalUsage != null) {
                        // 非流式完整响应（Anthropic 命名法）同样吸收归一
                        anthropicUsage.onCompleteJson(finalUsage);
                    }
                    NormalizedUsage finalAnthropic = anthropicUsage.current();
                    finalUsage = finalAnthropic == null ? null : UsageNormalizer.toOpenAiJson(finalAnthropic);
                }
                if (finalUsage == null) {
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
                metering.onCallFinished(adm.requestId(), sent.retrySeq(), finalUsage);
                accessLog.log(callLog(adm, sent, stream, anthropic, "ended", 200, startedAt, finalUsage));
                metrics.recordCall("ended", anthropic ? "anthropic" : "openai", stream,
                        Duration.ofNanos(System.nanoTime() - startedAt));
            } catch (java.io.IOException relayFailure) {
                // T08 恢复-4/5：流中异常（上游断连/体流超时/客户端断开）一律汇入同一持久化收尾——
                // 不让调用悬挂在 streaming 态；失败尝试不计费，成本不混用户消费
                metering.onCallInterrupted(adm.requestId(), sent.retrySeq());
                accessLog.log(callLog(adm, sent, stream, anthropic, "interrupted", null, startedAt, null));
                metrics.recordCall("interrupted", anthropic ? "anthropic" : "openai", stream,
                        Duration.ofNanos(System.nanoTime() - startedAt));
            }
        };
        return ResponseEntity.ok().contentType(contentType).body(body);
    }

    private record SentAttempt(UpstreamResponse response, int retrySeq, ChannelRepository.ChannelRow channel) {}

    /** 组装访问日志载荷（软件设计 §6.9）：只取标识、计量与结果，不含正文。 */
    private GatewayCallLog callLog(Admission adm, SentAttempt sent, boolean stream, boolean anthropic,
            String outcome, Integer httpStatus, long startedAt, String usageJson) {
        NormalizedUsage usage = usageNormalizer.normalize(usageJson);
        return new GatewayCallLog(adm.requestId(), adm.replyId(), adm.modelId(), sent.channel().id(),
                anthropic ? "anthropic" : "openai", stream, sent.retrySeq() + 1, outcome, httpStatus, null,
                (System.nanoTime() - startedAt) / 1_000_000, usage.input(), usage.output(), usage.cacheRead(),
                usage.cacheWrite(), usage.precision().name().toLowerCase());
    }

    private static int rawBodyLength(String digest, byte[] rawBody) {
        return rawBody == null ? 0 : rawBody.length;
    }

    /** 错误分类重试与故障转移（PoC-5 语义）；返回最终成功尝试与其 retry_seq。
     * encodeCandidate 按模型适配器的 param_mapping 编码（协议差异在调用侧闭包收敛）。 */
    SentAttempt sendWithFailover(
            Admission adm,
            List<Candidate> candidates,
            java.util.function.Function<Candidate, byte[]> encodeCandidate,
            boolean stream) {
        int candidateIndex = 0;
        int retrySeq = 0;
        int sameChannelRetries = 0;
        while (true) {
            Candidate candidate = candidates.get(candidateIndex);
            byte[] upstreamBody;
            try {
                upstreamBody = encodeCandidate.apply(candidate);
            } catch (RuntimeException e) {
                admission.markAttemptFailed(adm.requestId(), retrySeq, e.getClass().getSimpleName(), null);
                candidateIndex++;
                sameChannelRetries = 0;
                if (candidateIndex >= candidates.size()) {
                    throw new ApiException(
                            ApiError.GATEWAY_CHANNEL_UNAVAILABLE,
                            HttpStatus.SERVICE_UNAVAILABLE,
                            "无可用渠道/切换穷尽（最后一次错误：" + e.getClass().getSimpleName() + "）");
                }
                guard.admitCall(adm.replyId(), adm.requestId());
                retrySeq = admission.recordSwitchAttempt(
                        adm,
                        candidates.get(candidateIndex).channel(),
                        candidates.get(candidateIndex).upstreamModelId());
                continue;
            }
            UpstreamResponse response = null;
            Integer failureStatus = null;
            String failureName = null;
            ChannelRuntimeConfig config = adapters.resolve(candidate.channel());
            try {
                response = upstream.send(
                        config.baseUrl(),
                        admission.decryptKey(candidate.channel()),
                        upstreamBody,
                        stream,
                        ParamMapping.ANTHROPIC.equals(config.protocol()),
                        Duration.ofMillis(config.timeoutMs()));
                if (response.statusCode() < 200 || response.statusCode() >= 300) {
                    failureStatus = response.statusCode();
                    failureName = "HTTP_" + failureStatus;
                }
            } catch (Exception e) {
                failureName = e.getClass().getSimpleName();
            }
            if (failureName == null) {
                return new SentAttempt(response, retrySeq, candidate.channel());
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
            int maxRetries = config.maxRetries();
            if (errorClass == Class.RETRYABLE && sameChannelRetries < maxRetries) {
                retrySeq = admission.recordSwitchAttempt(
                        adm, candidate.channel(), candidate.upstreamModelId());
                sameChannelRetries++;
                continue;
            }
            candidateIndex++;
            sameChannelRetries = 0;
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

    private static byte[] replayMarker(String requestId) {
        return ("{\"request_id\":\"" + requestId + "\",\"status\":\"in_flight\",\"replayed\":true}")
                .getBytes(StandardCharsets.UTF_8);
    }
}
