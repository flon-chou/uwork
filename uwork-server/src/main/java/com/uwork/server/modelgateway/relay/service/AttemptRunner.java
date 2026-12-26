package com.uwork.server.modelgateway.relay.service;

import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.channel.service.ChannelHealth;
import com.uwork.server.modelgateway.relay.manager.Backoff;
import com.uwork.server.modelgateway.relay.manager.UpstreamClient;
import com.uwork.server.modelgateway.relay.model.GatewayCallKind;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.platform.audit.service.AuditService;
import com.uwork.server.commerce.billing.service.GuardService;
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

/**
 * 候选尝试环：逐候选编码发送 → 交失败分类器裁决 → 同渠道重试（退避）或切换；每次实际尝试独立
 * retry_seq 且先落库，失败尝试不计费。候选序由路由阶段按健康度排定并经准入落库（retry_seq=0 绑定
 * 首候选），本环必须按传入顺序发送，不另行排序。
 */
@Component
public class AttemptRunner {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final int ERROR_BRIEF_BYTES = 2048;
    private static final int ERROR_BRIEF_CHARS = 200;
    /** 决策入口上游短超时（代码常量，非配置面；§6.5.8）。 */
    private static final Duration DECISION_UPSTREAM_TIMEOUT = Duration.ofSeconds(5);

    public record SentAttempt(UpstreamClient.UpstreamResponse response, int retrySeq, ChannelDO channel) {}

    /**
     * 尝试环终局失败：携带尝试次数与最后渠道供访问日志与指标使用。这两个字段不进 ProblemDetail
     * （客户端只见错误码与 detail），也不写日志正文。
     */
    public static final class Failure extends ApiException {
        private final int attempts;
        private final String lastChannelId;

        private Failure(String code, HttpStatus status, String detail, Integer upstreamStatus,
                int attempts, String lastChannelId) {
            super(code, status, detail);
            if (upstreamStatus != null) {
                withProperty("http_status", upstreamStatus);
            }
            this.attempts = attempts;
            this.lastChannelId = lastChannelId;
        }

        public int attempts() {
            return attempts;
        }

        public String lastChannelId() {
            return lastChannelId;
        }
    }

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
            Function<ChannelRouter.Candidate, byte[]> encoder, boolean stream, boolean anthropicProtocol,
            GatewayCallKind kind)
            throws InterruptedException {
        GatewayCallKind callKind = kind == null ? GatewayCallKind.CHAT : kind;
        int index = 0;
        int sameChannelRetries = 0;
        int retrySeq = 0;
        int attempts = 0;
        boolean onlyModelFault = true;
        String lastError = null;
        while (true) {
            ChannelRouter.Candidate candidate = candidates.get(index);
            String channelId = candidate.channel().id();
            attempts++;
            ChannelRuntimeConfig config = deps.adapters().resolve(candidate.channel());
            byte[] body;
            try {
                body = encoder.apply(candidate);
            } catch (RuntimeException e) {
                // 编码失败没有发生上游调用：标记失败后切下一候选；切换前守卫复检不变（PoC-5）
                deps.admission().markAttemptFailed(adm.requestId(), retrySeq, "ENCODE", null);
                deps.metrics().attempt("failed", channelId);
                onlyModelFault = false;
                lastError = "ENCODE";
                index++;
                sameChannelRetries = 0;
                if (index >= candidates.size()) {
                    throw failure(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                            unavailableDetail(lastError), null, attempts, channelId);
                }
                deps.guard().admitCall(adm.replyId(), adm.requestId());
                deps.metrics().switchChannel();
                retrySeq = deps.admission().recordSwitchAttempt(
                        adm, candidates.get(index).channel(), candidates.get(index).upstreamModelId());
                continue;
            }
            UpstreamClient.UpstreamResponse response = null;
            FailureClassifier.Cause cause = null;
            Integer status = null;
            String errorName = null;
            try {
                String key = deps.admission().decryptKey(candidate.channel());
                if (callKind == GatewayCallKind.RERANK
                        && (config.rerankUrl() == null || config.rerankUrl().isBlank())) {
                    // 重排目标不支持属渠道配置故障，不作为网络错误重试
                    deps.admission().markAttemptFailed(adm.requestId(), retrySeq, "RERANK_TARGET_UNSUPPORTED", null);
                    deps.metrics().attempt("failed", channelId);
                    throw failure(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                            "渠道不支持重排调用", null, attempts, channelId);
                }
                if (callKind == GatewayCallKind.DECISION
                        && (config.decisionUrl() == null || config.decisionUrl().isBlank())) {
                    deps.admission().markAttemptFailed(adm.requestId(), retrySeq, "DECISION_TARGET_UNSUPPORTED", null);
                    deps.metrics().attempt("failed", channelId);
                    throw failure(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                            "渠道不支持决策调用", null, attempts, channelId);
                }
                response = switch (callKind) {
                    case EMBEDDING -> deps.upstream().sendEmbeddings(config.baseUrl(), key, body,
                            Duration.ofMillis(config.timeoutMs()));
                    case RERANK -> deps.upstream().sendRerank(config.rerankUrl(), key, body,
                            Duration.ofMillis(config.timeoutMs()));
                    case DECISION -> deps.upstream().sendDecision(config.decisionUrl(), key, body,
                            DECISION_UPSTREAM_TIMEOUT);
                    case CHAT -> deps.upstream().send(config.baseUrl(), key, body, stream, anthropicProtocol,
                            Duration.ofMillis(config.timeoutMs()));
                };
                status = response.statusCode();
                if (status < 200 || status >= 300) {
                    cause = FailureClassifier.Cause.HTTP;
                }
            } catch (ApiException e) {
                // 目标地址缺失/非法等配置故障：显式失败，不进入网络错误重试
                String targetReason = callKind == GatewayCallKind.RERANK
                        ? "RERANK_TARGET_UNSUPPORTED"
                        : callKind == GatewayCallKind.DECISION ? "DECISION_TARGET_UNSUPPORTED" : "TARGET_UNSUPPORTED";
                deps.admission().markAttemptFailed(adm.requestId(), retrySeq, targetReason, null);
                deps.metrics().attempt("failed", channelId);
                throw failure(e.code(), e.status(), e.getMessage(), null, attempts, channelId);
            } catch (InterruptedException e) {
                // 中断不是上游失败：恢复中断标记后上抛，不进入重试与退避
                Thread.currentThread().interrupt();
                throw e;
            } catch (Exception e) {
                cause = FailureClassifier.Cause.NETWORK;
                errorName = e.getClass().getSimpleName();
            }
            if (cause == null) {
                deps.health().recordSuccess(channelId);
                deps.metrics().attempt("ended", channelId);
                return new SentAttempt(response, retrySeq, candidate.channel());
            }
            FailureClassifier.Action action = deps.classifier().classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, cause, status);
            String retryAfter = null;
            String brief = null;
            if (response != null) {
                // 失败响应体一律关闭：释放连接并取消体流看守任务
                try (InputStream in = response.body()) {
                    retryAfter = response.headers().firstValue("retry-after").orElse(null);
                    // 只有用户参数错误需要回给客户端的摘要才读取错误体；其余立即处置，
                    // 不被「已发错误头、错误体停滞」的上游拖到空闲超时才切换
                    if (action == FailureClassifier.Action.FAIL_USER) {
                        brief = readErrorBrief(in);
                    }
                } catch (Exception ignored) {
                    // 错误体不可读不影响失败处置
                }
            }
            int httpStatus = status == null ? -1 : status;
            // 失败尝试：is_billable=0（平台承担，重复用量不重复计费；§5.4.3「重试」行）
            deps.admission().markAttemptFailed(adm.requestId(), retrySeq, errorName == null ? "HTTP_" + status : errorName, status);
            deps.metrics().attempt("failed", channelId);
            lastError = errorName == null ? "HTTP_" + status : errorName;
            switch (action) {
                case FAIL_USER -> throw failure(ApiError.GATEWAY_UPSTREAM_REJECTED, HttpStatus.BAD_REQUEST,
                        "上游拒绝了请求" + (brief == null ? "" : "：" + brief), httpStatus, attempts, channelId);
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
                        // 每个模型只有一个渠道（ADR-028），渠道内重试是唯一的再发送路径：重试前同样复检
                        // 轮次/余额/额度（PoC-5：已停止不得重试）
                        deps.guard().admitCall(adm.replyId(), adm.requestId());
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
            if (index >= candidates.size()) {
                throw onlyModelFault
                        ? failure(ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND,
                                "候选渠道均无该上游模型（最后一次错误：" + lastError + "）", httpStatus, attempts, channelId)
                        : failure(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                                unavailableDetail(lastError), null, attempts, channelId);
            }
            // 切换前重新检查轮次/余额/额度（PoC-5：已停止不得重试，耗尽不切换直接拒）
            deps.guard().admitCall(adm.replyId(), adm.requestId());
            deps.metrics().switchChannel();
            retrySeq = deps.admission().recordSwitchAttempt(
                    adm, candidates.get(index).channel(), candidates.get(index).upstreamModelId());
        }
    }

    private static String unavailableDetail(String lastError) {
        return "无可用渠道/切换穷尽（最后一次错误：" + lastError + "）";
    }

    private static Failure failure(String code, HttpStatus status, String detail, Integer upstreamStatus,
            int attempts, String lastChannelId) {
        return new Failure(code, status, detail, upstreamStatus, attempts, lastChannelId);
    }

    /** 读上游错误体首行的 message（截 200 字）；只用于回给客户端，绝不写日志、不进审计。 */
    static String readErrorBrief(InputStream in) {
        try {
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
