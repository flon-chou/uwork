package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.audit.AuditService;
import com.uwork.server.billing.GuardService;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 候选尝试环：按健康度排序 → 逐候选编码发送 → 交失败分类器裁决；每次实际尝试独立 retry_seq 且先落库。 */
@Component
public class AttemptRunner {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final int ERROR_BRIEF_BYTES = 2048;
    private static final int ERROR_BRIEF_CHARS = 200;

    public record SentAttempt(UpstreamClient.UpstreamResponse response, int retrySeq, ChannelRepository.ChannelRow channel) {}

    public record Deps(AdmissionService admission, ChannelAdapterService adapters, FailureClassifier classifier,
            Backoff backoff, ChannelHealth health, UpstreamClient upstream, GuardService guard, AuditService audit,
            GatewayMetrics metrics) {}

    private final Deps deps;

    public AttemptRunner(AdmissionService admission, ChannelAdapterService adapters, FailureClassifier classifier,
            Backoff backoff, ChannelHealth health, UpstreamClient upstream, GuardService guard, AuditService audit,
            GatewayMetrics metrics) {
        this.deps = new Deps(admission, adapters, classifier, backoff, health, upstream, guard, audit, metrics);
    }

    public SentAttempt run(AdmissionService.Admission adm, List<ChannelRouter.Candidate> candidates,
            Function<ChannelRouter.Candidate, byte[]> encoder, boolean stream, boolean anthropicProtocol)
            throws InterruptedException {
        List<ChannelRouter.Candidate> ordered = deps.health().order(candidates, c -> c.channel().id(), ChannelRouter.Candidate::upstreamModelId);
        int index = 0;
        int sameChannelRetries = 0;
        int retrySeq = 0;
        boolean onlyModelFault = true;
        String lastError = null;
        while (true) {
            ChannelRouter.Candidate candidate = ordered.get(index);
            ChannelRuntimeConfig config = deps.adapters().resolve(candidate.channel());
            byte[] body;
            try {
                body = encoder.apply(candidate);
            } catch (RuntimeException e) {
                // 编码失败没有发生上游调用：不守卫复检，标记失败后直接切下一候选
                deps.admission().markAttemptFailed(adm.requestId(), retrySeq, "ENCODE", null);
                onlyModelFault = false;
                lastError = "ENCODE";
                index++;
                sameChannelRetries = 0;
                if (index >= ordered.size()) {
                    throw unavailable(lastError);
                }
                retrySeq = deps.admission().recordSwitchAttempt(adm, ordered.get(index).channel(), ordered.get(index).upstreamModelId());
                deps.metrics().switchChannel();
                continue;
            }
            UpstreamClient.UpstreamResponse response = null;
            FailureClassifier.Cause cause = null;
            Integer status = null;
            String errorName = null;
            try {
                response = deps.upstream().send(config.baseUrl(), deps.admission().decryptKey(candidate.channel()), body,
                        stream, anthropicProtocol, Duration.ofMillis(config.timeoutMs()));
                status = response.statusCode();
                if (status < 200 || status >= 300) {
                    cause = FailureClassifier.Cause.HTTP;
                }
            } catch (Exception e) {
                cause = FailureClassifier.Cause.NETWORK;
                errorName = e.getClass().getSimpleName();
            }
            String channelId = candidate.channel().id();
            if (cause == null) {
                deps.health().recordSuccess(channelId);
                deps.metrics().attempt("ended", channelId);
                return new SentAttempt(response, retrySeq, candidate.channel());
            }
            String retryAfter = response == null ? null : response.headers().firstValue("retry-after").orElse(null);
            String brief = response == null ? null : readErrorBrief(response);
            int httpStatus = status == null ? -1 : status;
            deps.admission().markAttemptFailed(adm.requestId(), retrySeq, errorName == null ? "HTTP_" + status : errorName, status);
            deps.metrics().attempt("failed", channelId);
            lastError = errorName == null ? "HTTP_" + status : errorName;
            FailureClassifier.Action action = deps.classifier().classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, cause, status);
            switch (action) {
                case FAIL_USER -> throw new ApiException(ApiError.GATEWAY_UPSTREAM_REJECTED, HttpStatus.BAD_REQUEST,
                        "上游拒绝了请求" + (brief == null ? "" : "：" + brief)).withProperty("http_status", httpStatus);
                case FAIL_PLATFORM_CHANNEL -> {
                    deps.health().recordFailure(channelId, null, true);
                    deps.audit().appendSystem("gateway", "gateway.channel_fault", "model_channel", channelId, null,
                            Map.<String, Object>of("http_status", httpStatus, "reason", "auth"));
                    deps.metrics().channelFault("auth");
                    onlyModelFault = false;
                }
                case FAIL_PLATFORM_CHANNEL_MODEL -> {
                    deps.health().recordFailure(channelId, candidate.upstreamModelId(), false);
                    deps.audit().appendSystem("gateway", "gateway.channel_fault", "model_channel", channelId, null,
                            Map.<String, Object>of("http_status", httpStatus, "reason", "model",
                                    "upstream_model_id", candidate.upstreamModelId()));
                    deps.metrics().channelFault("model");
                }
                case RETRY_SAME -> {
                    onlyModelFault = false;
                    if (sameChannelRetries < config.maxRetries()) {
                        deps.metrics().retry();
                        deps.backoff().pause(sameChannelRetries, retryAfter);
                        retrySeq = deps.admission().recordSwitchAttempt(adm, candidate.channel(), candidate.upstreamModelId());
                        sameChannelRetries++;
                        continue;
                    }
                }
                default -> onlyModelFault = false;
            }
            index++;
            sameChannelRetries = 0;
            if (index >= ordered.size()) {
                throw onlyModelFault
                        ? new ApiException(ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND,
                                "候选渠道均无该上游模型（最后一次错误：" + lastError + "）")
                        : unavailable(lastError);
            }
            // 切换前重新检查轮次/余额/额度（PoC-5：已停止不得重试，耗尽不切换直接拒）
            deps.guard().admitCall(adm.replyId(), adm.requestId());
            deps.metrics().switchChannel();
            retrySeq = deps.admission().recordSwitchAttempt(adm, ordered.get(index).channel(), ordered.get(index).upstreamModelId());
        }
    }

    private static ApiException unavailable(String lastError) {
        return new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                "无可用渠道/切换穷尽（最后一次错误：" + lastError + "）");
    }

    /** 读上游错误体首行的 message（截 200 字）；只用于回给客户端，绝不写日志。 */
    static String readErrorBrief(UpstreamClient.UpstreamResponse response) {
        try (InputStream in = response.body()) {
            byte[] buffer = new byte[ERROR_BRIEF_BYTES];
            int read = in.readNBytes(buffer, 0, ERROR_BRIEF_BYTES);
            JsonNode root = MAPPER.readTree(new String(buffer, 0, read, StandardCharsets.UTF_8));
            String message = root.path("error").path("message").isTextual() ? root.path("error").path("message").asString()
                    : root.path("message").isTextual() ? root.path("message").asString() : null;
            if (message == null) {
                return null;
            }
            String firstLine = message.lines().findFirst().orElse("");
            return firstLine.length() > ERROR_BRIEF_CHARS ? firstLine.substring(0, ERROR_BRIEF_CHARS) : firstLine;
        } catch (Exception e) {
            return null;
        }
    }
}
