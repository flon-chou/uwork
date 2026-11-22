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
 * 严格模型身份（P-3）＋当前许可复查（T05 价格-2：撤权立即拒绝新增调用）；统一守卫与 admitted
 * 落库同一主体事务（T06 F17：数据库事务不跨网络等待）；request_id 幂等以唯一键兜底消除
 * 「先检查后插入」空档（守卫-4：并发同 ID 恰一次真实发送，冲突拒绝）；每调用记录准入时刻
 * UTC 月份（F18：不沿用轮次月份，跨月旧轮新调用结算进当期）。
 */
@Service
public class AdmissionService {

    private static final java.time.format.DateTimeFormatter CALL_PERIOD_UTC =
            java.time.format.DateTimeFormatter.ofPattern("yyyy-MM");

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
    private final com.uwork.server.billing.RulesResolver rules;
    private final com.uwork.server.billing.BillingSubjectRepository subjects;
    private final JdbcTemplate jdbc;
    private final ClockHolder clock;
    private final org.springframework.transaction.support.TransactionTemplate tx;
    private final tools.jackson.databind.ObjectMapper mapper;

    public AdmissionService(
            GatewayTokenRepository tokens,
            DeviceRepository devices,
            ChannelAdminService channelAdmin,
            ChannelRouter router,
            SettleBatchRepository batches,
            GuardService guard,
            PriceRepository prices,
            com.uwork.server.billing.RulesResolver rules,
            com.uwork.server.billing.BillingSubjectRepository subjects,
            JdbcTemplate jdbc,
            ClockHolder clock,
            org.springframework.transaction.support.TransactionTemplate tx,
            tools.jackson.databind.ObjectMapper mapper) {
        this.tokens = tokens;
        this.devices = devices;
        this.channelAdmin = channelAdmin;
        this.router = router;
        this.batches = batches;
        this.guard = guard;
        this.prices = prices;
        this.rules = rules;
        this.subjects = subjects;
        this.jdbc = jdbc;
        this.clock = clock;
        this.tx = tx;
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
        if ("closing".equals(batch.status())) {
            // T08 恢复-3：结束请求已受理，closing 拒绝新调用（在途调用各自收尾）
            throw new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "closing 轮拒绝新调用");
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

        // 3. 严格模型身份（P-3）＋当前许可复查（价格-2：撤权立即拒绝新增调用，§3.3）
        // ＋路由候选序（ChannelRouter：优先级→权重→启用状态）
        if ("organization".equals(batch.ownerType())) {
            try {
                rules.requireModelAllowed(batch.ownerId(), model);
            } catch (IllegalArgumentException e) {
                // T06/US-ENT-09 三层拒绝第①层：云端模型网关 403（预检层保持 400 语义不变）
                throw new ApiException(
                        null, HttpStatus.FORBIDDEN, "模型不在组织白名单：" + model + "（网关层拒绝）");
            }
        } else {
            rules.requirePlanModelAllowed(batch.accountId(), model);
        }
        java.util.List<ChannelRouter.Candidate> candidates = router.route(model);
        ChannelRouter.Candidate first = candidates.get(0);
        ChannelRepository.ChannelRow channel = first.channel();
        String upstreamModelId = first.upstreamModelId();
        // T05（F13）：实际模型须在预检冻结价格集内——record 快照为该模型的不可变子集
        // ＋本次尝试渠道的供应商成本快照（§3.3：逐尝试冻结；备渠道/重试不沿用主渠道成本）
        PricingSnapshot snapshot = PricingSnapshot.fromJson(batch.pricingSnapshot());
        snapshot.model(model);
        String attemptSnapshot = subsetWithProviderCost(snapshot, model, channel);
        // 每调用记录准入时刻 UTC 月份（F18：不沿用轮次月份；跨月旧轮新调用结算进当期）
        String callPeriod = "organization".equals(batch.ownerType())
                ? CALL_PERIOD_UTC.format(clock.now().atZone(java.time.ZoneOffset.UTC))
                : null;

        // 4. request_id 幂等快路径（§5.5.2-2：摘要/归属一致回读在途，不重发上游）；
        // 并发空档由唯一键 uq_gateway_call 兜底（步骤 6 事务内回读裁决）
        List<Map<String, Object>> existing = jdbc.queryForList(
                "SELECT request_digest, account_id, reply_id FROM business_gateway_call_record"
                        + " WHERE request_id = ? ORDER BY retry_seq DESC LIMIT 1",
                requestId);
        if (!existing.isEmpty()) {
            return replayedOrConflict(existing.get(0), device, batch, replyId, requestId, digest,
                    channel, upstreamModelId, callPeriod, attemptSnapshot, model);
        }

        // 5+6. 统一守卫与 admitted 落库同一主体事务（F17：资格/额度检查与写入原子；
        // 网络等待全在事务外）。首触初始化在事务外（T07 F19）。
        subjects.ensure(batch.ownerType(), batch.ownerId());
        record AdmitOutcome(com.uwork.server.billing.dto.GuardVerdict stopped, Admission admission) {}
        AdmitOutcome outcome = tx.execute(status -> {
            com.uwork.server.billing.dto.GuardVerdict verdict = guard.verdictInTx(batch);
            if (verdict.should_stop()) {
                return new AdmitOutcome(verdict, null);
            }
            try {
                jdbc.update(
                        "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                                + " auth_session_id, owner_type, owner_id, quota_period, channel_id, model_id,"
                                + " upstream_model_id, request_id, request_digest, retry_seq, status,"
                                + " usage_precision, is_stream, pricing_snapshot, is_billable)"
                                + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'admitted',"
                                + " 'unknown', ?, ?, 1)",
                        ShortId.next(),
                        replyId,
                        device.accountId(),
                        device.id(),
                        batch.authSessionId(),
                        batch.ownerType(),
                        batch.ownerId(),
                        callPeriod,
                        channel.id(),
                        model,
                        upstreamModelId,
                        requestId,
                        digest,
                        stream,
                        attemptSnapshot);
                return new AdmitOutcome(null, admissionOf(device, batch, replyId, requestId, channel,
                        upstreamModelId, false, model, callPeriod, digest, attemptSnapshot));
            } catch (org.springframework.dao.DuplicateKeyException e) {
                // 守卫-4：并发同 request_id 的唯一键兜底——回读裁决回放或冲突（事务内无变更提交）
                Map<String, Object> prior = jdbc.queryForMap(
                        "SELECT request_digest, account_id, reply_id FROM business_gateway_call_record"
                                + " WHERE request_id = ? ORDER BY retry_seq DESC LIMIT 1",
                        requestId);
                return new AdmitOutcome(null, replayedOrConflict(prior, device, batch, replyId,
                        requestId, digest, channel, upstreamModelId, callPeriod, attemptSnapshot, model));
            }
        });
        if (outcome.stopped() != null) {
            throw guard.exhaustionOf(outcome.stopped().stop_reason());
        }
        return outcome.admission();
    }

    /** 回放/冲突裁决：摘要与归属一致＝在途回放（不重发上游）；否则 CALL_CONFLICT。 */
    private Admission replayedOrConflict(
            Map<String, Object> prior,
            DeviceRepository.DeviceRow device,
            BatchRow batch,
            String replyId,
            String requestId,
            String digest,
            ChannelRepository.ChannelRow channel,
            String upstreamModelId,
            String callPeriod,
            String attemptSnapshot,
            String model) {
        if (!digest.equals(prior.get("request_digest"))
                || !device.accountId().equals(prior.get("account_id"))
                || !replyId.equals(prior.get("reply_id"))) {
            throw new ApiException(
                    ApiError.BILLING_CALL_CONFLICT,
                    HttpStatus.CONFLICT,
                    "request_id 内容/归属冲突（同请求 ID 不允许替换模型/归属/请求内容）");
        }
        return admissionOf(device, batch, replyId, requestId, channel, upstreamModelId, true, model,
                callPeriod, digest, attemptSnapshot);
    }

    private Admission admissionOf(
            DeviceRepository.DeviceRow device,
            BatchRow batch,
            String replyId,
            String requestId,
            ChannelRepository.ChannelRow channel,
            String upstreamModelId,
            boolean replayed,
            String model,
            String callPeriod,
            String digest,
            String attemptSnapshot) {
        return new Admission(
                device.accountId(),
                device.id(),
                batch.authSessionId(),
                replyId,
                requestId,
                channel,
                upstreamModelId,
                channelAdmin.decryptKey(channel),
                replayed,
                model,
                batch.ownerType(),
                batch.ownerId(),
                callPeriod,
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

    /**
     * 切换渠道后的新尝试落库（admitted 先于发送同型；备渠道成本独立冻结，§3.3）。
     * T06 守卫-4：序号分配与落库在同一重试环内以唯一键兜底——并发重试交错时重取序号重插，
     * 消除「先查 MAX 后插入」空档；返回实际落库序号。
     */
    public int recordSwitchAttempt(
            Admission adm, ChannelRepository.ChannelRow channel, String upstreamModelId) {
        PricingSnapshot snapshot = PricingSnapshot.fromJson(adm.pricingSnapshot());
        snapshot.model(adm.modelId());
        String attemptSnapshot = subsetWithProviderCost(snapshot, adm.modelId(), channel);
        org.springframework.dao.DuplicateKeyException lastConflict = null;
        for (int attempt = 0; attempt < 8; attempt++) {
            int retrySeq = nextRetrySeq(adm.requestId());
            try {
                jdbc.update(
                        "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                                + " auth_session_id, owner_type, owner_id, quota_period, channel_id, model_id,"
                                + " upstream_model_id, request_id, request_digest, retry_seq, status,"
                                + " usage_precision, pricing_snapshot, is_billable)"
                                + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admitted',"
                                + " 'unknown', ?, 1)",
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
                return retrySeq;
            } catch (org.springframework.dao.DuplicateKeyException e) {
                lastConflict = e; // 并发重试交错：重取序号再试
            }
        }
        throw new ApiException(
                ApiError.BILLING_CALL_CONFLICT, HttpStatus.CONFLICT, "重试序号并发冲突");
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
