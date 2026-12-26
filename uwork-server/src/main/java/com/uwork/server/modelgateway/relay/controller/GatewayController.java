package com.uwork.server.modelgateway.relay.controller;

import com.uwork.server.modelgateway.adapter.service.GatewayCodec;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.relay.manager.Backoff;
import com.uwork.server.modelgateway.relay.model.AnthropicMessagesRequest;
import com.uwork.server.modelgateway.relay.model.GatewayCallLog;
import com.uwork.server.modelgateway.relay.model.GatewayChatRequest;
import com.uwork.server.modelgateway.relay.model.GatewayCallKind;
import com.uwork.server.modelgateway.relay.model.GatewayDecisionRequest;
import com.uwork.server.modelgateway.relay.model.GatewayEmbeddingsRequest;
import com.uwork.server.modelgateway.relay.model.GatewayRerankRequest;
import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import com.uwork.server.modelgateway.relay.model.Protocol;
import com.uwork.server.modelgateway.relay.service.AdmissionService;
import com.uwork.server.modelgateway.relay.service.AnthropicUsageAccumulator;
import com.uwork.server.modelgateway.relay.service.AttemptRunner;
import com.uwork.server.modelgateway.relay.service.ChannelRouter;
import com.uwork.server.modelgateway.relay.service.FailureClassifier;
import com.uwork.server.modelgateway.relay.service.GatewayAccessLogger;
import com.uwork.server.modelgateway.relay.service.GatewayMetrics;
import com.uwork.server.modelgateway.relay.service.MeteringEndpoint;
import com.uwork.server.modelgateway.relay.service.ReplayResponder;
import com.uwork.server.modelgateway.relay.service.StreamingRelayResponses;
import com.uwork.server.modelgateway.relay.service.UsageNormalizer;
import com.uwork.server.modelgateway.relay.service.StreamGuardObserver;
import com.uwork.server.common.RecoveryProbeAccessor;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.billing.service.GuardService;
import com.uwork.server.commerce.billing.service.PricingSnapshot;
import com.uwork.server.commerce.billing.service.UsageObserver;
import com.uwork.server.modelgateway.relay.service.AdmissionService.Admission;
import com.uwork.server.modelgateway.relay.service.ChannelRouter.Candidate;
import com.uwork.server.commerce.pricing.service.PricingCalculator;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.dto.TokenUsage;
import jakarta.servlet.http.HttpServletRequest;
import java.io.InputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.function.Function;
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
 * 链路：令牌鉴权→解码（入口 DTO 字段面即白名单）→候选（ChannelRouter：等权随机＋健康度排序）→
 * 守卫与 admitted 先落库→重放裁决（409 BILLING_CALL_REPLAYED）→候选尝试环（AttemptRunner：
 * 失败分类、退避、渠道健康度、切换前守卫复检、失败尝试不计费）→SSE 逐帧中继与流中观测→
 * 结算收尾并写访问日志与指标（中继链路重设计，2026-11-29）。本类只做编排：字段解析在
 * UsageNormalizer，失败判定在 FailureClassifier，重试节奏在 Backoff。
 * 两口共用同一准入/守卫/结算链；协议差异收敛在解码、上游编码/发送与用量帧归并三个分支点。
 */
@RestController
public class GatewayController {

    private static final tools.jackson.databind.ObjectMapper MAPPER = new tools.jackson.databind.ObjectMapper();

    private final AdmissionService admission;
    private final ChannelRouter router;
    private final ModelCatalogService models;
    private final AttemptRunner attemptRunner;
    private final GatewayCodec codec;
    private final GuardService guard;
    private final MeteringEndpoint metering;
    private final UsageNormalizer usageNormalizer;
    private final GatewayAccessLogger accessLog;
    private final GatewayMetrics metrics;
    private final RecoveryProbeAccessor recoveryProbe;
    private final ClockHolder clock;

    public GatewayController(
            AdmissionService admission,
            ChannelRouter router,
            ModelCatalogService models,
            AttemptRunner attemptRunner,
            GatewayCodec codec,
            GuardService guard,
            MeteringEndpoint metering,
            UsageNormalizer usageNormalizer,
            GatewayAccessLogger accessLog,
            GatewayMetrics metrics,
            @org.springframework.beans.factory.annotation.Autowired(required = false)
                    RecoveryProbeAccessor recoveryProbe,
            ClockHolder clock) {
        this.admission = admission;
        this.router = router;
        this.models = models;
        this.attemptRunner = attemptRunner;
        this.codec = codec;
        this.guard = guard;
        this.metering = metering;
        this.usageNormalizer = usageNormalizer;
        this.accessLog = accessLog;
        this.metrics = metrics;
        this.recoveryProbe = recoveryProbe;
        this.clock = clock;
    }

    @PostMapping(value = "/api/v1/model-gateway/v1/chat/completions")
    public ResponseEntity<StreamingResponseBody> chat(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "X-UWork-Reply-Id", required = false) String replyId,
            @RequestHeader(value = "X-UWork-Request-Id", required = false) String requestId,
            @RequestBody byte[] rawBody,
            HttpServletRequest request) {
        if (authorization == null || !authorization.startsWith("Bearer ")) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "需要 Bearer 网关令牌与 X-UWork-Reply-Id/X-UWork-Request-Id 头");
        }
        return serve(authorization.substring("Bearer ".length()), replyId, requestId, rawBody, false, request);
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
            @RequestBody byte[] rawBody,
            HttpServletRequest request) {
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
        return serve(token, replyId, requestId, rawBody, true, request);
    }

    /**
     * 统一嵌入出口（§6.5.6、ADR-031）：OpenAI 兼容、非流式；入口协议 openai，仅 openai 协议渠道承载；
     * 沿用四关联准入、轮归属头、调用记录、访问日志与用量归一（仅输入用量）。
     */
    @PostMapping(value = "/api/v1/model-gateway/v1/embeddings")
    public ResponseEntity<byte[]> embeddings(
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
        return serveEmbeddings(authorization.substring("Bearer ".length()), replyId, requestId, rawBody);
    }

    /** 统一重排出口（§6.5.7）：非流式；沿用令牌、四关联准入、重放、访问日志 protocol=rerank、指标与 source=rerank 结算。 */
    @PostMapping(value = "/api/v1/model-gateway/v1/reranks")
    public ResponseEntity<byte[]> reranks(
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
        return serveRerank(authorization.substring("Bearer ".length()), replyId, requestId, rawBody);
    }

    /** 统一决策出口（§6.5.8、ADR-044）：非流式整包；沿用令牌、四关联准入、重放、访问日志 protocol=decisions、指标与 source=decision 结算。 */
    @PostMapping(value = "/api/v1/model-gateway/v1/decisions")
    public ResponseEntity<byte[]> decisions(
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
        return serveDecision(authorization.substring("Bearer ".length()), replyId, requestId, rawBody);
    }

    /** 决策出口主链：严格解码→描述类型校验→候选→准入→重放→尝试环→整包原样透传→用量归一结算→访问日志与指标。 */
    private ResponseEntity<byte[]> serveDecision(
            String token, String replyId, String requestId, byte[] rawBody) {
        long startedAt = System.nanoTime();
        if (replyId == null || replyId.isBlank() || requestId == null || requestId.isBlank()) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "需要网关令牌与 X-UWork-Reply-Id/X-UWork-Request-Id 头");
        }
        GatewayDecisionRequest decisionRequest;
        try {
            decisionRequest = codec.decodeDecision(rawBody);
        } catch (IllegalArgumentException e) {
            metrics.reject(ApiError.GATEWAY_PARAM_REJECTED);
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        String model = decisionRequest.model();
        String digest = GatewayCodec.digestOf(rawBody);
        models.requireGatewayReady(model,
                com.uwork.server.common.ModelPurpose.DECISION,
                com.uwork.server.common.BillingProfile.DECISION_INPUT);
        List<Candidate> candidates = router.route(model, Protocol.OPENAI);
        Admission adm;
        try {
            adm = admission.admit(token, replyId, requestId, model, digest, false, candidates);
        } catch (ApiException e) {
            if (ApiError.BILLING_CALL_CONFLICT.equals(e.code())) {
                metrics.conflict();
            }
            throw e;
        }
        if (adm.replayed()) {
            metrics.replay();
            throw ReplayResponder.replayed(adm.requestId());
        }
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("ADMITTED_BEFORE_SEND");
        }
        Function<Candidate, byte[]> encodeCandidate = candidate ->
                codec.encodeDecisionUpstream(decisionRequest, candidate.upstreamModelId());
        AttemptRunner.SentAttempt sent;
        try {
            sent = attemptRunner.run(adm, candidates, encodeCandidate, false, false, GatewayCallKind.DECISION);
        } catch (AttemptRunner.Failure failure) {
            accessLog.log(callLog(adm, failure.lastChannelId(), failure.attempts(), false, "decisions",
                    outcomeOf(failure), failure.status().value(), null, startedAt, null));
            metrics.recordCall(outcomeOf(failure), "decisions", false,
                    Duration.ofNanos(System.nanoTime() - startedAt));
            if (ApiError.GATEWAY_UPSTREAM_REJECTED.equals(failure.code())) {
                metrics.reject(failure.code());
            }
            throw failure;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "等待重试退避时被中断");
        }
        long acceptedAt = System.nanoTime();
        String upstreamRequestId =
                sent.response().headers().firstValue("x-request-id").orElse(null);
        metering.onUpstreamAccepted(adm.requestId(), sent.retrySeq(), upstreamRequestId, false);
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("UPSTREAM_ACCEPTED");
        }
        byte[] responseBytes;
        try (InputStream in = sent.response().body()) {
            responseBytes = in.readAllBytes();
        } catch (java.io.IOException relayFailure) {
            metering.onCallInterrupted(adm.requestId(), sent.retrySeq());
            accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, false, "decisions",
                    "interrupted", HttpStatus.SERVICE_UNAVAILABLE.value(),
                    millisBetween(startedAt, acceptedAt), startedAt, null));
            metrics.recordCall("interrupted", "decisions", false,
                    Duration.ofNanos(System.nanoTime() - startedAt));
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "上游响应体读取中断");
        }
        String responseText = new String(responseBytes, StandardCharsets.UTF_8);
        try {
            tools.jackson.databind.JsonNode root = MAPPER.readTree(responseText);
            if (root == null || !root.isObject()) {
                throw new IllegalArgumentException("响应必须是 JSON 对象");
            }
        } catch (Exception malformed) {
            metering.onCallInterrupted(adm.requestId(), sent.retrySeq());
            accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, false, "decisions",
                    "interrupted", HttpStatus.SERVICE_UNAVAILABLE.value(),
                    millisBetween(startedAt, acceptedAt), startedAt, null));
            metrics.recordCall("interrupted", "decisions", false,
                    Duration.ofNanos(System.nanoTime() - startedAt));
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "上游决策响应格式无效");
        }
        metering.onCallFinished(adm.requestId(), sent.retrySeq(), responseText, GatewayCallKind.DECISION);
        accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, false, "decisions",
                "ended", 200, millisBetween(startedAt, acceptedAt), startedAt, responseText));
        metrics.recordCall("ended", "decisions", false,
                Duration.ofNanos(System.nanoTime() - startedAt));
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(responseBytes);
    }

    /** 重排出口主链：解码→描述类型校验→候选（仅 openai 协议）→准入→重放→尝试环→整包响应归一→用量结算→访问日志与指标。 */
    private ResponseEntity<byte[]> serveRerank(
            String token, String replyId, String requestId, byte[] rawBody) {
        long startedAt = System.nanoTime();
        if (replyId == null || replyId.isBlank() || requestId == null || requestId.isBlank()) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "需要网关令牌与 X-UWork-Reply-Id/X-UWork-Request-Id 头");
        }
        GatewayRerankRequest rerankRequest;
        try {
            rerankRequest = codec.decodeRerank(rawBody);
        } catch (IllegalArgumentException e) {
            metrics.reject(ApiError.GATEWAY_PARAM_REJECTED);
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        String model = rerankRequest.model();
        String digest = GatewayCodec.digestOf(rawBody);
        models.requireGatewayReady(model,
                com.uwork.server.common.ModelPurpose.RERANK,
                com.uwork.server.common.BillingProfile.RERANK_INPUT);
        List<Candidate> candidates = router.route(model, Protocol.OPENAI);
        Admission adm;
        try {
            adm = admission.admit(token, replyId, requestId, model, digest, false, candidates);
        } catch (ApiException e) {
            if (ApiError.BILLING_CALL_CONFLICT.equals(e.code())) {
                metrics.conflict();
            }
            throw e;
        }
        if (adm.replayed()) {
            metrics.replay();
            throw ReplayResponder.replayed(adm.requestId());
        }
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("ADMITTED_BEFORE_SEND");
        }
        Function<Candidate, byte[]> encodeCandidate = candidate -> {
            boolean dashscopeNative = "dashscope".equals(candidate.channel().provider())
                    && candidate.channel().customBaseUrl() == null;
            return codec.encodeRerankUpstream(rerankRequest, candidate.upstreamModelId(), dashscopeNative);
        };
        AttemptRunner.SentAttempt sent;
        try {
            sent = attemptRunner.run(adm, candidates, encodeCandidate, false, false, GatewayCallKind.RERANK);
        } catch (AttemptRunner.Failure failure) {
            accessLog.log(callLog(adm, failure.lastChannelId(), failure.attempts(), false, "rerank",
                    outcomeOf(failure), failure.status().value(), null, startedAt, null));
            metrics.recordCall(outcomeOf(failure), "rerank", false,
                    Duration.ofNanos(System.nanoTime() - startedAt));
            if (ApiError.GATEWAY_UPSTREAM_REJECTED.equals(failure.code())) {
                metrics.reject(failure.code());
            }
            throw failure;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "等待重试退避时被中断");
        }
        long acceptedAt = System.nanoTime();
        String upstreamRequestId =
                sent.response().headers().firstValue("x-request-id").orElse(null);
        metering.onUpstreamAccepted(adm.requestId(), sent.retrySeq(), upstreamRequestId, false);
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("UPSTREAM_ACCEPTED");
        }
        byte[] responseBytes;
        try (InputStream in = sent.response().body()) {
            responseBytes = in.readAllBytes();
        } catch (java.io.IOException relayFailure) {
            metering.onCallInterrupted(adm.requestId(), sent.retrySeq());
            accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, false, "rerank",
                    "interrupted", HttpStatus.SERVICE_UNAVAILABLE.value(),
                    millisBetween(startedAt, acceptedAt), startedAt, null));
            metrics.recordCall("interrupted", "rerank", false,
                    Duration.ofNanos(System.nanoTime() - startedAt));
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "上游响应体读取中断");
        }
        byte[] normalized;
        try {
            normalized = normalizeRerankResponse(new String(responseBytes, StandardCharsets.UTF_8));
        } catch (IllegalArgumentException malformed) {
            metering.onCallInterrupted(adm.requestId(), sent.retrySeq());
            accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, false, "rerank",
                    "interrupted", HttpStatus.SERVICE_UNAVAILABLE.value(),
                    millisBetween(startedAt, acceptedAt), startedAt, null));
            metrics.recordCall("interrupted", "rerank", false,
                    Duration.ofNanos(System.nanoTime() - startedAt));
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "上游重排响应格式无效");
        }
        String normalizedJson = new String(normalized, StandardCharsets.UTF_8);
        metering.onCallFinished(adm.requestId(), sent.retrySeq(), normalizedJson, GatewayCallKind.RERANK);
        accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, false, "rerank",
                "ended", 200, millisBetween(startedAt, acceptedAt), startedAt, normalizedJson));
        metrics.recordCall("ended", "rerank", false,
                Duration.ofNanos(System.nanoTime() - startedAt));
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(normalized);
    }

    /** 上游重排响应统一为 {results:[{index,relevance_score}], usage?}（兼容 DashScope output.results 与自定义 results）。 */
    private static byte[] normalizeRerankResponse(String responseText) {
        try {
            tools.jackson.databind.JsonNode root = MAPPER.readTree(responseText);
            if (root == null || !root.isObject()) {
                throw new IllegalArgumentException("响应必须是 JSON 对象");
            }
            tools.jackson.databind.JsonNode resultsNode = root.path("output").path("results");
            if (!resultsNode.isArray()) {
                resultsNode = root.path("results");
            }
            if (!resultsNode.isArray()) {
                throw new IllegalArgumentException("缺少 results 数组");
            }
            tools.jackson.databind.node.ObjectNode out = MAPPER.createObjectNode();
            tools.jackson.databind.node.ArrayNode results = out.putArray("results");
            for (tools.jackson.databind.JsonNode item : resultsNode) {
                if (!item.isObject()) throw new IllegalArgumentException("results 元素必须是对象");
                tools.jackson.databind.JsonNode index = item.path("index");
                tools.jackson.databind.JsonNode score = item.path("relevance_score");
                if (!index.isIntegralNumber() || !index.canConvertToInt() || !score.isNumber()) {
                    throw new IllegalArgumentException("results 元素缺少 index/relevance_score");
                }
                tools.jackson.databind.node.ObjectNode result = results.addObject();
                result.put("index", index.asInt());
                result.put("relevance_score", score.decimalValue());
            }
            tools.jackson.databind.JsonNode usage = root.path("usage");
            if (usage.isObject()) {
                out.set("usage", usage);
            }
            return MAPPER.writeValueAsBytes(out);
        } catch (IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalArgumentException("上游重排响应不是合法 JSON");
        }
    }

    /** 嵌入出口主链：解码→候选（仅 openai 协议）→准入→重放裁决→尝试环→整包响应读取→用量归一结算→访问日志与指标。 */
    private ResponseEntity<byte[]> serveEmbeddings(
            String token, String replyId, String requestId, byte[] rawBody) {
        long startedAt = System.nanoTime();
        if (replyId == null || replyId.isBlank() || requestId == null || requestId.isBlank()) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "需要网关令牌与 X-UWork-Reply-Id/X-UWork-Request-Id 头");
        }
        GatewayEmbeddingsRequest embeddingRequest;
        try {
            embeddingRequest = codec.decodeEmbeddings(rawBody);
        } catch (IllegalArgumentException e) {
            metrics.reject(ApiError.GATEWAY_PARAM_REJECTED);
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        String model = embeddingRequest.model();
        String digest = GatewayCodec.digestOf(rawBody);
        // 平台价未就绪或模型描述类型不匹配不触达上游（§6.5.6）：就绪判定先于路由与准入
        models.requireGatewayReady(model,
                com.uwork.server.common.ModelPurpose.EMBEDDING,
                com.uwork.server.common.BillingProfile.EMBEDDING_INPUT);
        List<Candidate> candidates = router.route(model, Protocol.OPENAI);
        Admission adm;
        try {
            adm = admission.admit(token, replyId, requestId, model, digest, false, candidates);
        } catch (ApiException e) {
            if (ApiError.BILLING_CALL_CONFLICT.equals(e.code())) {
                metrics.conflict();
            }
            throw e;
        }
        if (adm.replayed()) {
            metrics.replay();
            throw ReplayResponder.replayed(adm.requestId());
        }
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("ADMITTED_BEFORE_SEND");
        }
        Function<Candidate, byte[]> encodeCandidate = candidate ->
                codec.encodeEmbeddingsUpstream(embeddingRequest, candidate.upstreamModelId());
        AttemptRunner.SentAttempt sent;
        try {
            sent = attemptRunner.run(adm, candidates, encodeCandidate, false, false, GatewayCallKind.EMBEDDING);
        } catch (AttemptRunner.Failure failure) {
            accessLog.log(callLog(adm, failure.lastChannelId(), failure.attempts(), false, "embeddings",
                    outcomeOf(failure), failure.status().value(), null, startedAt, null));
            metrics.recordCall(outcomeOf(failure), "embeddings", false,
                    Duration.ofNanos(System.nanoTime() - startedAt));
            if (ApiError.GATEWAY_UPSTREAM_REJECTED.equals(failure.code())) {
                metrics.reject(failure.code());
            }
            throw failure;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "等待重试退避时被中断");
        }
        long acceptedAt = System.nanoTime();
        String upstreamRequestId =
                sent.response().headers().firstValue("x-request-id").orElse(null);
        metering.onUpstreamAccepted(adm.requestId(), sent.retrySeq(), upstreamRequestId, false);
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("UPSTREAM_ACCEPTED");
        }
        byte[] responseBytes;
        try (InputStream in = sent.response().body()) {
            responseBytes = in.readAllBytes();
        } catch (java.io.IOException relayFailure) {
            // 首字节后不重试：已准入调用统一走中断收尾，不计费、不残留 streaming 态
            metering.onCallInterrupted(adm.requestId(), sent.retrySeq());
            accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, false, "embeddings",
                    "interrupted", HttpStatus.SERVICE_UNAVAILABLE.value(),
                    millisBetween(startedAt, acceptedAt), startedAt, null));
            metrics.recordCall("interrupted", "embeddings", false,
                    Duration.ofNanos(System.nanoTime() - startedAt));
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "上游响应体读取中断");
        }
        String responseText = new String(responseBytes, StandardCharsets.UTF_8);
        metering.onCallFinished(adm.requestId(), sent.retrySeq(), responseText, GatewayCallKind.EMBEDDING);
        accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, false, "embeddings",
                "ended", 200, millisBetween(startedAt, acceptedAt), startedAt, responseText));
        metrics.recordCall("ended", "embeddings", false,
                Duration.ofNanos(System.nanoTime() - startedAt));
        MediaType contentType = MediaType.parseMediaType(sent.response().contentType());
        return ResponseEntity.ok().contentType(contentType).body(responseBytes);
    }

    /** 两口共用主链：解码→候选排序→准入→重放裁决→候选尝试环→逐帧中继观测→结算收尾＋访问日志与指标。 */
    private ResponseEntity<StreamingResponseBody> serve(
            String token, String replyId, String requestId, byte[] rawBody, boolean anthropic,
            HttpServletRequest request) {
        long startedAt = System.nanoTime();
        Instant callTime = clock.now();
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
            metrics.reject(ApiError.GATEWAY_PARAM_REJECTED);
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        String model = anthropic ? anthropicRequest.model() : openaiRequest.model();
        boolean stream = Boolean.TRUE.equals(anthropic ? anthropicRequest.stream() : openaiRequest.stream());
        String digest = GatewayCodec.digestOf(rawBody);
        String requiredProtocol = anthropic ? Protocol.ANTHROPIC : Protocol.OPENAI;
        models.requireGatewayReady(model,
                com.uwork.server.common.ModelPurpose.CHAT,
                com.uwork.server.common.BillingProfile.CHAT_TOKEN);
        // 候选序在此排定（等权随机＋健康度），准入按该序落库，尝试环按同一序发送
        List<Candidate> candidates = router.route(model, requiredProtocol);
        Admission adm;
        try {
            adm = admission.admit(token, replyId, requestId, model, digest, stream, candidates);
        } catch (ApiException e) {
            if (ApiError.BILLING_CALL_CONFLICT.equals(e.code())) {
                metrics.conflict();
            }
            throw e;
        }
        if (adm.replayed()) {
            metrics.replay();
            throw ReplayResponder.replayed(adm.requestId());
        }
        if (recoveryProbe != null) {
            recoveryProbe.blockAt("ADMITTED_BEFORE_SEND"); // T08 恢复-1 注入点：已准入、未发送
        }

        final GatewayChatRequest openaiReq = openaiRequest;
        final AnthropicMessagesRequest anthropicReq = anthropicRequest;
        Function<Candidate, byte[]> encodeCandidate = anthropic
                ? candidate -> codec.encodeAnthropicUpstream(anthropicReq, candidate.upstreamModelId())
                : candidate -> codec.encodeUpstream(openaiReq, candidate.upstreamModelId());
        AttemptRunner.SentAttempt sent;
        try {
            sent = attemptRunner.run(adm, candidates, encodeCandidate, stream, anthropic, GatewayCallKind.CHAT);
        } catch (AttemptRunner.Failure failure) {
            // 尝试环终局失败（上游拒绝用户参数／候选穷尽／均无该模型）：同样是已准入的调用，
            // 留一行访问日志与结果指标（§6.9「每次调用一行」），错误体摘要只回客户端不进日志
            accessLog.log(callLog(adm, failure.lastChannelId(), failure.attempts(), stream,
                    protocolOf(anthropic), outcomeOf(failure), failure.status().value(), null, startedAt, null));
            metrics.recordCall(outcomeOf(failure), protocolOf(anthropic), stream,
                    Duration.ofNanos(System.nanoTime() - startedAt));
            if (ApiError.GATEWAY_UPSTREAM_REJECTED.equals(failure.code())) {
                metrics.reject(failure.code());
            }
            throw failure;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                    "等待重试退避时被中断");
        }
        // 上游已受理＝首批响应字节到达，即访问日志的首字节时延口径
        long acceptedAt = System.nanoTime();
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
            PricingSnapshot.ModelPriceSet attemptPrice = PricingSnapshot.fromJson(adm.pricingSnapshot()).only();
            final long[] lastEstimatedChars = {0};
            // Anthropic 用量分帧（message_start 持 input/message_delta 持 output）经累积器归一；
            // OpenAI usage 帧为完整对象直接实测（§5.5.2-3/4；§6.9 用量映射）
            AnthropicUsageAccumulator anthropicUsage =
                    anthropic ? new AnthropicUsageAccumulator() : null;
            // 流中观测经异步合流器落库：中继读循环只登记最新应计，不因数据库事务阻塞 token 转发
            StreamGuardObserver guardObserver =
                    new StreamGuardObserver(guard, adm.replyId(), adm.requestId());
            try {
                UsageObserver.RelayResult observed = UsageObserver.relayAndObserve(
                        sent.response().body(),
                        out,
                        // T06 守卫-1（F15）：每条 data 帧边界触发流中观测——usage 帧按冻结价实测累计，
                        // 无 usage 帧按已收输出估算（每 512 字符节流），EOF 前即可拒绝后续调用
                        (dataLine, receivedChars) -> {
                            try {
                                BigDecimal observedCredits;
                                if (anthropicUsage != null) {
                                    anthropicUsage.onDataFrame(dataLine);
                                    NormalizedUsage partial = anthropicUsage.current();
                                    if (partial != null && partial.measured()) {
                                        observedCredits = measuredObservedCredits(partial, attemptPrice, callTime);
                                    } else if (receivedChars - lastEstimatedChars[0] < 512) {
                                        return;
                                    } else {
                                        lastEstimatedChars[0] = receivedChars;
                                        observedCredits = UsageObserver.estimateObservedCredits(
                                                rawBodyLength(adm.requestDigest(), rawBody),
                                                receivedChars,
                                                attemptPrice,
                                                callTime);
                                    }
                                } else if (dataLine.contains("\"usage\"")) {
                                    observedCredits = measuredObservedCredits(
                                            usageNormalizer.normalize(dataLine), attemptPrice, callTime);
                                } else {
                                    if (receivedChars - lastEstimatedChars[0] < 512) {
                                        return;
                                    }
                                    lastEstimatedChars[0] = receivedChars;
                                    observedCredits = UsageObserver.estimateObservedCredits(
                                            rawBodyLength(adm.requestDigest(), rawBody),
                                            receivedChars,
                                            attemptPrice,
                                            callTime);
                                }
                                guardObserver.offer(observedCredits);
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
                    finalUsage = finalAnthropic == null ? null : UsageNormalizer.toAnthropicJson(finalAnthropic);
                }
                if (finalUsage == null) {
                    // 无最终 usage：按输入与已收输出估算触发停止判定（§5.5.2-4；结束按 unknown 记账）
                    guardObserver.offer(UsageObserver.estimateObservedCredits(
                            rawBodyLength(adm.requestDigest(), rawBody),
                            observed.observedChars(),
                            attemptPrice,
                            callTime));
                }
                // EOF 前同步冲刷流中观测欠账：收尾后该调用的在途已观测应计即为最新值
                guardObserver.flush();
                metering.onCallFinished(adm.requestId(), sent.retrySeq(), finalUsage);
                accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, stream,
                        protocolOf(anthropic), "ended", 200, millisBetween(startedAt, acceptedAt),
                        startedAt, finalUsage));
                metrics.recordCall("ended", protocolOf(anthropic), stream,
                        Duration.ofNanos(System.nanoTime() - startedAt));
            } catch (RuntimeException failure) {
                guardObserver.flush();
                throw failure;
            } catch (java.io.IOException relayFailure) {
                // T08 恢复-4/5：流中异常（上游断连/体流超时/客户端断开）一律汇入同一持久化收尾——
                // 不让调用悬挂在 streaming 态；失败尝试不计费，成本不混用户消费
                guardObserver.flush();
                metering.onCallInterrupted(adm.requestId(), sent.retrySeq());
                accessLog.log(callLog(adm, sent.channel().id(), sent.retrySeq() + 1, stream,
                        protocolOf(anthropic), "interrupted", null,
                        millisBetween(startedAt, acceptedAt), startedAt, null));
                metrics.recordCall("interrupted", protocolOf(anthropic), stream,
                        Duration.ofNanos(System.nanoTime() - startedAt));
            }
        };
        StreamingRelayResponses.withoutContainerAsyncTimeout(request);
        ResponseEntity.BodyBuilder response = ResponseEntity.ok().contentType(contentType);
        if (stream) {
            // 流式响应禁用缓存与反代缓冲（对齐 AgentCore 流式出口头）
            response.cacheControl(org.springframework.http.CacheControl.noCache())
                    .header("X-Accel-Buffering", "no");
        }
        return response.body(body);
    }

    /** 尝试环终局失败的结果名：上游拒绝用户参数＝rejected，候选穷尽／均无该模型＝unavailable。 */
    static String outcomeOf(AttemptRunner.Failure failure) {
        return ApiError.GATEWAY_UPSTREAM_REJECTED.equals(failure.code()) ? "rejected" : "unavailable";
    }

    /**
     * 实测在途观测：归一后的累计用量 × 尝试冻结价。未实测（输入不可识别）或无价格返回 0，
     * 由估算路径接管；字段解析不在此处做（UsageNormalizer 的唯一职责）。
     */
    public static BigDecimal measuredObservedCredits(NormalizedUsage usage, PricingSnapshot.ModelPriceSet attemptPrice) {
        return measuredObservedCredits(usage, attemptPrice, Instant.now());
    }

    /**
     * 实测在途观测：归一后的累计用量 × 尝试冻结价（阶梯/时段/思考模式按发生时刻与输入长度解析）。
     * 未实测（输入不可识别）返回 0，由估算路径接管；缓存口径按用量字段形态归一。
     */
    public static BigDecimal measuredObservedCredits(
            NormalizedUsage usage, PricingSnapshot.ModelPriceSet attemptPrice, Instant occurredAt) {
        if (usage == null || !usage.measured() || attemptPrice == null) {
            return BigDecimal.ZERO;
        }
        TokenUsage tokenUsage = new TokenUsage(usage.input(), usage.output(), usage.cacheRead(), usage.cacheWrite());
        boolean cacheInPrompt = !"anthropic".equals(usage.sourceForm());
        long requestInputLength = PricingCalculator.requestInputLength(tokenUsage, cacheInPrompt);
        boolean reasoningOutput = usage.reasoning() != null && usage.reasoning() > 0;
        DimensionPrices effective = attemptPrice.resolvePrices(
                occurredAt, requestInputLength, reasoningOutput);
        return PricingCalculator.rawCredits(tokenUsage, effective, List.of(), cacheInPrompt);
    }

    /**
     * 组装访问日志载荷（软件设计 §6.9）：只取标识、计量与结果，不含正文、提示词与上游原始响应。
     * http_status 是回给客户端的状态；ttfbMs 为上游受理时延，未到达上游受理的失败为 null。
     */
    private GatewayCallLog callLog(Admission adm, String channelId, int attempts, boolean stream,
            String protocol, String outcome, Integer httpStatus, Long ttfbMs, long startedAt, String usageJson) {
        NormalizedUsage usage = "embeddings".equals(protocol)
                ? usageNormalizer.normalizeEmbedding(usageJson)
                : "rerank".equals(protocol)
                        ? usageNormalizer.normalizeRerank(usageJson)
                        : "decisions".equals(protocol)
                                ? usageNormalizer.normalizeDecision(usageJson)
                                : usageNormalizer.normalize(usageJson);
        return new GatewayCallLog(adm.requestId(), adm.replyId(), adm.modelId(), channelId,
                protocol, stream, attempts, outcome, httpStatus, ttfbMs,
                (System.nanoTime() - startedAt) / 1_000_000, usage.input(), usage.output(), usage.cacheRead(),
                usage.cacheWrite(), usage.precision().name().toLowerCase());
    }

    private static String protocolOf(boolean anthropic) {
        return anthropic ? "anthropic" : "openai";
    }

    private static Long millisBetween(long startedAt, long endAt) {
        return (endAt - startedAt) / 1_000_000;
    }

    private static int rawBodyLength(String digest, byte[] rawBody) {
        return rawBody == null ? 0 : rawBody.length;
    }
}
