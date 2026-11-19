package com.uwork.server.gateway;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.billing.GuardService;
import com.uwork.server.billing.SettleBatchRepository;
import com.uwork.server.billing.SettleBatchRepository.BatchRow;
import com.uwork.server.gateway.ChannelJson.CatalogEntry;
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
            boolean replayed) {}

    private final GatewayTokenRepository tokens;
    private final DeviceRepository devices;
    private final ChannelAdminService channelAdmin;
    private final SettleBatchRepository batches;
    private final GuardService guard;
    private final JdbcTemplate jdbc;
    private final ClockHolder clock;
    private final tools.jackson.databind.ObjectMapper mapper;

    public AdmissionService(
            GatewayTokenRepository tokens,
            DeviceRepository devices,
            ChannelAdminService channelAdmin,
            SettleBatchRepository batches,
            GuardService guard,
            JdbcTemplate jdbc,
            ClockHolder clock,
            tools.jackson.databind.ObjectMapper mapper) {
        this.tokens = tokens;
        this.devices = devices;
        this.channelAdmin = channelAdmin;
        this.batches = batches;
        this.guard = guard;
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

        // 3. 严格模型身份（P-3）：model 必须精确命中平台统一目录（渠道 model_catalog 承载）
        ChannelRepository.ChannelRow channel = resolveChannel(model);
        String upstreamModelId = catalogEntryOf(channel, model).upstreamModelId();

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
                    true);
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
                batch.pricingSnapshot());

        return new Admission(
                device.accountId(),
                device.id(),
                batch.authSessionId(),
                replyId,
                requestId,
                channel,
                upstreamModelId,
                channelAdmin.decryptKey(channel),
                false);
    }

    /** 严格模型身份解析：命中平台目录的启用渠道（优先级降序；Task 9 ChannelRouter 接管权重路由）。 */
    private ChannelRepository.ChannelRow resolveChannel(String modelId) {
        for (ChannelRepository.ChannelRow channel : channelAdmin.listActive()) {
            if (catalogEntryOf(channel, modelId) != null) {
                return channel;
            }
        }
        throw new ApiException(
                ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND, "模型不在平台目录：" + modelId);
    }

    private CatalogEntry catalogEntryOf(ChannelRepository.ChannelRow channel, String modelId) {
        for (CatalogEntry entry : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
            if (entry.modelId().equals(modelId)) {
                return entry;
            }
        }
        return null;
    }
}
