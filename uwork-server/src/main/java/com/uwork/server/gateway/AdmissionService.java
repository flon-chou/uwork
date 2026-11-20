package com.uwork.server.gateway;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.billing.GuardService;
import com.uwork.server.billing.PricingSnapshot;
import com.uwork.server.pricing.PriceRepository;
import com.uwork.server.billing.SettleBatchRepository;
import com.uwork.server.billing.SettleBatchRepository.BatchRow;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import java.sql.Timestamp;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 四关联准入（架构 §4：已登录账号＋设备＋有效轮次＋计费主体；§5.5.2-2）：
 * 网关令牌→设备→账号；X-UWork-Reply-Id/X-UWork-Request-Id；open 轮归属一致＋登录会话逐调用复查；
 * 严格模型身份（P-3）；统一守卫；admitted 记录先落库（request_digest，入库失败不发送）；
 * request_id 幂等（摘要/归属一致回读在途，不一致 CALL_CONFLICT）。
 */
@Service
public class AdmissionService {

    public record Admission(
            String accountId,
            String deviceId,
            String authSessionId,
            String replyId,
            String requestId,
            ChannelRepository.ChannelRow channel,
            String upstreamModelId,
            String apiKey,
            boolean replayed,
            String modelId,
            String ownerType,
            String ownerId,
            String quotaPeriod,
            String requestDigest,
            String pricingSnapshot) {}

    private final GatewayTokenRepository tokens;
    private final DeviceRepository devices;
    private final ChannelAdminService channelAdmin;
    private final ChannelRouter router;
    private final SettleBatchRepository batches;
    private final GuardService guard;
    private final PriceRepository prices;
    private final JdbcTemplate jdbc;
    private final ClockHolder clock;
    private final tools.jackson.databind.ObjectMapper mapper;

    public AdmissionService(
            GatewayTokenRepository tokens,
            DeviceRepository devices,
            ChannelAdminService channelAdmin,
            ChannelRouter router,
            SettleBatchRepository batches,
            GuardService guard,
            PriceRepository prices,
            JdbcTemplate jdbc,
            ClockHolder clock,
            tools.jackson.databind.ObjectMapper mapper) {
        this.tokens = tokens;
        this.devices = devices;
        this.channelAdmin = channelAdmin;
        this.router = router;
        this.batches = batches;
        this.guard = guard;
        this.prices = prices;
        this.jdbc = jdbc;
        this.clock = clock;
        this.mapper = mapper;
    }

    public Admission admit(
            String token, String replyId, String requestId, String model, String digest, boolean stream) {
        // 1. 网关令牌 → 设备 → 账号（§6.5.1 每设备一个网关令牌，技术凭证）
        var tokenRow = tokens
                .findByHash(DigestUtil.sha256Hex(token))
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "网关令牌无效"));
        if (!"active".equals(tokenRow.status())) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "网关令牌已吊销");
        }
        var device = devices
                .findById(tokenRow.deviceId())
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "网关令牌设备不存在"));
        if (!"active".equals(device.status())) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "设备已吊销");
        }

        // 2. open 轮四关联（§5.5.2-2：账号/设备/主体/会话逐调用复查）
        BatchRow batch = batches
                .findByReplyId(replyId)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_PRECHECK_REQUIRED, HttpStatus.CONFLICT, "轮不存在（未预检）"));
        if ("closed".equals(batch.status())) {
            throw new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "closed 轮不可重放");
        }
        if (batch.stopReason() != null) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次已停止：" + batch.stopReason());
        }
        if (batch.expiresAt().isBefore(clock.now())) {
            throw new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "open 轮租期已过");
        }
        if (!batch.accountId().equals(device.accountId()) || !batch.deviceId().equals(device.id())) {
            throw new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次归属不符");
        }
        // 登录会话复查：按 open 轮 auth_session_id 查行未撤销未过期、设备一致（§6.5.1 双校验；
        // DDL「桌面会话必填，网关拒绝无设备绑定的会话」）
        Map<String, Object> session = jdbc.queryForMap(
                "SELECT revoked_at, expires_at, device_id FROM business_auth_session WHERE id = ?",
                batch.authSessionId());
        if (session.get("revoked_at") != null
                || ((Timestamp) session.get("expires_at")).toInstant().isBefore(clock.now())
                || session.get("device_id") == null
                || !device.id().equals(session.get("device_id"))) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "登录会话已失效（网关拒绝无设备绑定的会话）");
        }

        // 3. 严格模型身份（P-3）＋路由候选序（ChannelRouter：优先级→权重→启用状态）
        java.util.List<ChannelRouter.Candidate> candidates = router.route(model);
        ChannelRouter.Candidate first = candidates.get(0);
        ChannelRepository.ChannelRow channel = first.channel();
        String upstreamModelId = first.upstreamModelId();
        // T05（F13）：实际模型须在预检冻结价格集内——record 快照为该模型的不可变子集
        // ＋本次尝试渠道的供应商成本快照（§3.3：逐尝试冻结；备渠道/重试不沿用主渠道成本）
        PricingSnapshot snapshot = PricingSnapshot.fromJson(batch.pricingSnapshot());
        snapshot.model(model);
        String attemptSnapshot = subsetWithProviderCost(snapshot, model, channel);

        // 4. request_id 幂等（§5.5.2-2：摘要/归属一致回读在途，不重发上游）
        List<Map<String, Object>> existing = jdbc.queryForList(
                "SELECT request_digest, account_id, reply_id FROM business_gateway_call_record"
                        + " WHERE request_id = ? ORDER BY retry_seq DESC LIMIT 1",
                requestId);
        if (!existing.isEmpty()) {
            Map<String, Object> prior = existing.get(0);
            if (!digest.equals(prior.get("request_digest"))
                    || !device.accountId().equals(prior.get("account_id"))
                    || !replyId.equals(prior.get("reply_id"))) {
                throw new ApiException(
                        ApiError.BILLING_CALL_CONFLICT,
                        HttpStatus.CONFLICT,
                        "request_id 内容/归属冲突（同请求 ID 不允许替换模型/归属/请求内容）");
            }
            return new Admission(
                    device.accountId(),
                    device.id(),
                    batch.authSessionId(),
                    replyId,
                    requestId,
                    channel,
                    upstreamModelId,
                    channelAdmin.decryptKey(channel),
                    true,
                    model,
                    batch.ownerType(),
                    batch.ownerId(),
                    batch.quotaPeriod(),
                    digest,
                    attemptSnapshot);
        }

        // 5. 统一守卫（不通过抛拒绝码）
        guard.admitCall(replyId, requestId);

        // 6. admitted 记录先落库（入库失败不发送；§5.5.2-2）
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, quota_period, channel_id, model_id,"
                        + " upstream_model_id, request_id, request_digest, retry_seq, status,"
                        + " usage_precision, is_stream, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'admitted', 'unknown', ?, ?, 1)",
                ShortId.next(),
                replyId,
                device.accountId(),
                device.id(),
                batch.authSessionId(),
                batch.ownerType(),
                batch.ownerId(),
                batch.quotaPeriod(),
                channel.id(),
                model,
                upstreamModelId,
                requestId,
                digest,
                stream,
                attemptSnapshot);

        return new Admission(
                device.accountId(),
                device.id(),
                batch.authSessionId(),
                replyId,
                requestId,
                channel,
                upstreamModelId,
                channelAdmin.decryptKey(channel),
                false,
                model,
                batch.ownerType(),
                batch.ownerId(),
                batch.quotaPeriod(),
                digest,
                attemptSnapshot);
    }

    /** 模型子集快照＋该渠道供应商成本（冻结进 admitted 记录；缺失即明确失败不零价兜底）。 */
    private String subsetWithProviderCost(
            PricingSnapshot snapshot, String modelId, ChannelRepository.ChannelRow channel) {
        String subset = snapshot.subsetJson(modelId);
        var cost = prices.findEffectiveProvider(channel.provider(), modelId, clock.now())
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_MODEL_NOT_FOUND,
                        HttpStatus.CONFLICT,
                        "渠道无该模型的生效供应商成本价（provider=" + channel.provider()
                                + " model=" + modelId + "）"));
        String costJson = new PricingSnapshot.ProviderCost(
                cost.id(), cost.currency(), cost.inputPerMtok(), cost.outputPerMtok(),
                cost.cacheReadPerMtok(), cost.cacheWritePerMtok()).toJson();
        return subset.substring(0, subset.length() - 1)
                + ",\"provider_cost\":" + costJson + "}";
    }

    /** 渠道密钥解密透传（重试环切换候选用）。 */
    public String decryptKey(ChannelRepository.ChannelRow channel) {
        return channelAdmin.decryptKey(channel);
    }

    /** 下一次实际尝试的 retry_seq（§6.7 PoC-5：每次实际尝试独立 retry_seq）。 */
    public int nextRetrySeq(String requestId) {
        Integer max = jdbc.queryForObject(
                "SELECT MAX(retry_seq) FROM business_gateway_call_record WHERE request_id = ?",
                Integer.class,
                requestId);
        return (max == null ? 0 : max) + 1;
    }

    /** 切换渠道后的新尝试落库（admitted 先于发送同型；备渠道成本独立冻结，§3.3）。 */
    public void recordSwitchAttempt(
            Admission adm, ChannelRepository.ChannelRow channel, String upstreamModelId, int retrySeq) {
        PricingSnapshot snapshot = PricingSnapshot.fromJson(adm.pricingSnapshot());
        snapshot.model(adm.modelId());
        String attemptSnapshot = subsetWithProviderCost(snapshot, adm.modelId(), channel);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, quota_period, channel_id, model_id,"
                        + " upstream_model_id, request_id, request_digest, retry_seq, status,"
                        + " usage_precision, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admitted', 'unknown', ?, 1)",
                ShortId.next(),
                adm.replyId(),
                adm.accountId(),
                adm.deviceId(),
                adm.authSessionId(),
                adm.ownerType(),
                adm.ownerId(),
                adm.quotaPeriod(),
                channel.id(),
                adm.modelId(),
                upstreamModelId,
                adm.requestId(),
                adm.requestDigest(),
                retrySeq,
                attemptSnapshot);
    }

    /** 失败尝试：is_billable=false（平台承担，不重复计费；§5.4.3「重试」行）。 */
    public void markAttemptFailed(
            String requestId, int retrySeq, String errorClass, Integer httpStatus) {
        jdbc.update(
                "UPDATE business_gateway_call_record SET status = 'failed', is_billable = 0,"
                        + " error_class = ?, http_status = ?, finished_at = NOW(6)"
                        + " WHERE request_id = ? AND retry_seq = ?",
                errorClass,
                httpStatus,
                requestId,
                retrySeq);
    }
}
