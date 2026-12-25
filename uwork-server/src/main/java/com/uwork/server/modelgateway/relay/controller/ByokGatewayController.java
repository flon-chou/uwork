package com.uwork.server.modelgateway.relay.controller;

import com.uwork.server.modelgateway.relay.model.ByokCallDO;
import com.uwork.server.modelgateway.relay.model.ByokCallPriorDO;
import com.uwork.server.modelgateway.adapter.service.ByokGatewayCodec;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.GatewayCodec;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.channel.service.ByokTargetPolicy;
import com.uwork.server.modelgateway.relay.service.ByokCallService;
import com.uwork.server.modelgateway.relay.manager.UpstreamClient;
import com.uwork.server.modelgateway.relay.model.ByokAnthropicMessagesRequest;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import com.uwork.server.modelgateway.relay.model.GatewayChatRequest;
import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import com.uwork.server.modelgateway.relay.model.Protocol;
import com.uwork.server.modelgateway.relay.service.AnthropicUsageAccumulator;
import com.uwork.server.modelgateway.relay.service.ErrorClassifier;
import com.uwork.server.modelgateway.relay.service.ReplayResponder;
import com.uwork.server.modelgateway.relay.service.StreamingRelayResponses;
import com.uwork.server.modelgateway.relay.service.UsageNormalizer;
import com.uwork.server.identity.device.service.GatewayTokenAuthenticator;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.billing.service.UsageObserver;
import com.uwork.server.modelgateway.relay.service.ErrorClassifier.Class;
import com.uwork.server.modelgateway.relay.manager.UpstreamClient.UpstreamResponse;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URI;
import java.time.Duration;
import java.util.Optional;
import java.util.function.Function;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** BYOK 网关出口：校验、落记录、重试发送、中继观测与收尾；不进轮次、守卫与结算。 */
@RestController
public class ByokGatewayController {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final GatewayTokenAuthenticator tokens;
    private final ByokTargetPolicy policy;
    private final ByokCallService calls;
    private final ChannelAdapterService adapters;
    private final ErrorClassifier classifier;
    private final GatewayCodec codec;
    private final UpstreamClient upstream;
    private final ByokGatewayCodec byokCodec;

    public ByokGatewayController(GatewayTokenAuthenticator tokens, ByokTargetPolicy policy,
            ByokCallService calls, ChannelAdapterService adapters, ErrorClassifier classifier,
            GatewayCodec codec, UpstreamClient upstream, ByokGatewayCodec byokCodec) {
        this.tokens = tokens;
        this.policy = policy;
        this.calls = calls;
        this.adapters = adapters;
        this.classifier = classifier;
        this.codec = codec;
        this.upstream = upstream;
        this.byokCodec = byokCodec;
    }

    @PostMapping("/api/v1/model-gateway/byok/v1/chat/completions")
    public ResponseEntity<StreamingResponseBody> chat(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "x-api-key", required = false) String apiKey,
            @RequestHeader(value = "X-UWork-Reply-Id", required = false) String replyId,
            @RequestHeader(value = "X-UWork-Request-Id", required = false) String requestId,
            @RequestHeader(value = "X-UWork-Byok-Base-Url", required = false) String baseUrl,
            @RequestHeader(value = "X-UWork-Byok-Key", required = false) String byokKey,
            @RequestBody byte[] rawBody,
            HttpServletRequest servletRequest) {
        String token = GatewayTokenAuthenticator.bearerOrApiKey(authorization, apiKey);
        if (token == null) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED,
                    "需要 Bearer 或 x-api-key 网关令牌");
        }
        GatewayChatRequest request;
        try {
            request = codec.decode(rawBody);
        } catch (IllegalArgumentException e) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        return serve(token, replyId, requestId, baseUrl, byokKey, Protocol.OPENAI, request.model(),
                Boolean.TRUE.equals(request.stream()), rawBody,
                config -> codec.encodeUpstream(request, request.model()), servletRequest);
    }

    @PostMapping("/api/v1/model-gateway/byok/anthropic/v1/messages")
    public ResponseEntity<StreamingResponseBody> messages(
            @RequestHeader(value = "x-api-key", required = false) String apiKey,
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "X-UWork-Reply-Id", required = false) String replyId,
            @RequestHeader(value = "X-UWork-Request-Id", required = false) String requestId,
            @RequestHeader(value = "X-UWork-Byok-Base-Url", required = false) String baseUrl,
            @RequestHeader(value = "X-UWork-Byok-Key", required = false) String byokKey,
            @RequestBody byte[] rawBody,
            HttpServletRequest servletRequest) {
        String token = GatewayTokenAuthenticator.bearerOrApiKey(authorization, apiKey);
        if (token == null) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED,
                    "需要 x-api-key 或 Authorization Bearer 网关令牌");
        }
        ByokAnthropicMessagesRequest request;
        try {
            request = byokCodec.decode(rawBody);
        } catch (IllegalArgumentException e) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        return serve(token, replyId, requestId, baseUrl, byokKey, Protocol.ANTHROPIC, request.model(),
                Boolean.TRUE.equals(request.stream()), rawBody,
                config -> byokCodec.encodeUpstream(request, request.model()), servletRequest);
    }

    /** 两协议共用主链；encoder 负责按运行配置的参数映射编码上游请求体。 */
    ResponseEntity<StreamingResponseBody> serve(
            String token, String replyId, String requestId, String baseUrl, String byokKey,
            String protocol, String model, boolean stream, byte[] rawBody,
            Function<ChannelRuntimeConfig, byte[]> encoder, HttpServletRequest servletRequest) {
        GatewayTokenAuthenticator.Device device = tokens.authenticate(token);
        if (replyId == null || replyId.isBlank() || requestId == null || requestId.isBlank()) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED,
                    "需要 X-UWork-Reply-Id 与 X-UWork-Request-Id 头");
        }
        if (baseUrl == null || baseUrl.isBlank() || byokKey == null || byokKey.isBlank()) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                    "需要 X-UWork-Byok-Base-Url 与 X-UWork-Byok-Key 头");
        }
        policy.requireAllowed(baseUrl);
        ChannelUpstreamRequest.validateApiKey(byokKey);
        ChannelRuntimeConfig config = adapters.resolveCustom(baseUrl, protocol);
        String digest = GatewayCodec.digestOf(rawBody);
        Optional<ByokCallPriorDO> prior = calls.findByRequestId(requestId);
        if (prior.isPresent()) {
            return replayOrConflict(prior.get(), device, replyId, requestId, digest);
        }
        ByokCallDO call = new ByokCallDO(replyId, device.accountId(),
                device.deviceId(), requestId, digest, protocol, hostOf(baseUrl), model, stream);
        SentAttempt sent;
        try {
            sent = sendWithRetry(call, config, byokKey, encoder, stream);
        } catch (DuplicateKeyException e) {
            ByokCallPriorDO row = calls.findByRequestId(requestId)
                    .orElseThrow(() -> new ApiException(
                            ApiError.BILLING_CALL_CONFLICT, HttpStatus.CONFLICT,
                            "request_id 内容/归属冲突"));
            return replayOrConflict(row, device, replyId, requestId, digest);
        }
        boolean anthropic = Protocol.ANTHROPIC.equals(protocol);
        StreamingResponseBody body = out -> relay(call, sent, anthropic, out);
        StreamingRelayResponses.withoutContainerAsyncTimeout(servletRequest);
        ResponseEntity.BodyBuilder response = ResponseEntity.ok()
                .contentType(stream ? MediaType.TEXT_EVENT_STREAM : MediaType.parseMediaType(sent.response().contentType()));
        if (stream) {
            response.cacheControl(org.springframework.http.CacheControl.noCache())
                    .header("X-Accel-Buffering", "no");
        }
        return response.body(body);
    }

    private ResponseEntity<StreamingResponseBody> replayOrConflict(
            ByokCallPriorDO row, GatewayTokenAuthenticator.Device device,
            String replyId, String requestId, String digest) {
        if (digest.equals(row.digest()) && device.accountId().equals(row.accountId())
                && replyId.equals(row.replyId())) {
            throw ReplayResponder.replayed(requestId);
        }
        throw new ApiException(ApiError.BILLING_CALL_CONFLICT, HttpStatus.CONFLICT,
                "request_id 内容/归属冲突");
    }

    private record SentAttempt(UpstreamResponse response, int retrySeq) {}

    /** 单目标重试：每次实际尝试独立落记录，失败尝试标记 failed；穷尽显式错误。 */
    private SentAttempt sendWithRetry(
            ByokCallDO call, ChannelRuntimeConfig config, String apiKey,
            Function<ChannelRuntimeConfig, byte[]> encoder, boolean stream) {
        int maxRetries = config.maxRetries();
        for (int attempt = 0; ; attempt++) {
            int retrySeq = attempt;
            calls.insertAttempt(call, retrySeq);
            UpstreamResponse response = null;
            Integer failureStatus = null;
            String failureName = null;
            try {
                response = upstream.send(config.baseUrl(), apiKey, encoder.apply(config), stream,
                        Protocol.ANTHROPIC.equals(config.protocol()),
                        Duration.ofMillis(config.timeoutMs()), policy.strict());
                if (response.statusCode() < 200 || response.statusCode() >= 300) {
                    failureStatus = response.statusCode();
                    failureName = "HTTP_" + failureStatus;
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                failureName = "InterruptedException";
            } catch (Exception e) {
                failureName = e.getClass().getSimpleName();
            }
            if (failureName == null) {
                return new SentAttempt(response, retrySeq);
            }
            closeFailureBody(response);
            calls.markFailed(call.requestId(), retrySeq, failureName, failureStatus);
            Class errorClass = classifier.classify(failureStatus, new IllegalStateException(failureName));
            if (errorClass == Class.PASS_THROUGH) {
                throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                        "上游返回 " + failureStatus + "（" + failureName + "）")
                        .withProperty("http_status", failureStatus == null ? -1 : failureStatus);
            }
            if (attempt >= maxRetries) {
                throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                        "自定义模型上游不可达（最后一次错误：" + failureName + "）");
            }
        }
    }

    private static void closeFailureBody(UpstreamResponse response) {
        if (response == null || response.body() == null) {
            return;
        }
        try {
            response.body().close();
        } catch (IOException ignored) {
            // 失败响应不再中继，关闭异常不覆盖原始上游错误
        }
    }

    /** 中继：Anthropic 用量分帧经累积器归一；收尾只写 tokens 与状态。 */
    private void relay(ByokCallDO call, SentAttempt sent, boolean anthropic, OutputStream out)
            throws IOException {
        AnthropicUsageAccumulator usage = anthropic ? new AnthropicUsageAccumulator() : null;
        try {
            UsageObserver.RelayResult observed = UsageObserver.relayAndObserve(
                    sent.response().body(), out,
                    usage == null ? (line, chars) -> { } : (line, chars) -> usage.onDataFrame(line));
            String finalUsage = observed.usageJson();
            if (usage != null) {
                if (!usage.hasUsage() && finalUsage != null) {
                    usage.onCompleteJson(finalUsage);
                }
                NormalizedUsage normalized = usage.current();
                finalUsage = normalized == null ? null : UsageNormalizer.toOpenAiJson(normalized);
            }
            calls.finish(call.requestId(), sent.retrySeq(), finalUsage);
        } catch (IOException e) {
            calls.interrupt(call.requestId(), sent.retrySeq());
            throw e;
        }
    }

    private static String hostOf(String baseUrl) {
        String host = URI.create(baseUrl).getHost();
        return host == null ? "" : host;
    }
}
