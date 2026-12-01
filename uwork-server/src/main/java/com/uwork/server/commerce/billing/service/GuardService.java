package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.commerce.billing.dao.SettleBatchRepository;
import com.uwork.server.identity.organization.service.OrgAccess;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.billing.model.SettleBatchDO;
import com.uwork.server.commerce.billing.dto.GuardVerdict;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.ZoneOffset;
import java.util.List;
import java.time.format.DateTimeFormatter;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 统一守卫与耗尽语义（软件设计 §5.5.2-4/5、§5.6）：
 * 实时有效余额＝max(0, 有效 lot 余额−本主体在途已观测应计)；成员有效额度同口径＋未覆盖一次最低费；
 * 任一耗尽→open 轮写 stop_reason；充值不复活已停止旧轮；拿不到守卫结果由调用方按拒绝处理（§5.5.2-5）。
 * T06（F16/F17）：裁决收敛为 verdictInTx 单一实现——准入（admitCall）、流中观测（observe）、
 * checkpoint 三路共用同一主体锁内裁决，checkpoint 不再自拼简化结果；
 * 成员在途观测按当前成员月份过滤（F18），调用守卫在事务外。
 */
@Service
public class GuardService {

    private static final DateTimeFormatter PERIOD_UTC = DateTimeFormatter.ofPattern("yyyy-MM");

    private final SettleBatchRepository batches;
    private final BillingSubjectRepository subjects;
    private final TransactionTemplate tx;
    private final JdbcTemplate jdbc;
    private final ClockHolder clock;

    public GuardService(
            SettleBatchRepository batches,
            BillingSubjectRepository subjects,
            TransactionTemplate tx,
            JdbcTemplate jdbc,
            ClockHolder clock) {
        this.batches = batches;
        this.subjects = subjects;
        this.tx = tx;
        this.jdbc = jdbc;
        this.clock = clock;
    }

    /** 每次模型/重试准入（§5.5.2-2 前半）；不通过抛对应拒绝码（已标停止）。 */
    public GuardVerdict admitCall(String replyId, String requestId) {
        SettleBatchDO batch = requireUsableRound(replyId);
        subjects.ensure(batch.ownerType(), batch.ownerId()); // 首触初始化在业务锁事务外（T07 F19）
        GuardVerdict verdict = tx.execute(status -> verdictInTx(batch));
        if (verdict.should_stop()) {
            throw exhaustionOf(verdict.stop_reason());
        }
        return verdict;
    }

    /** 流式观测更新也触发停止判定（§5.5.2-4）：返回裁决不抛错。 */
    public GuardVerdict observe(String replyId, String requestId, BigDecimal observedCredits) {
        SettleBatchDO batch = batches
                .findByReplyId(replyId)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_PRECHECK_REQUIRED, HttpStatus.CONFLICT, "轮不存在（未预检）"));
        jdbc.update(
                "UPDATE business_gateway_call_record SET observed_credits = ?, observed_at = NOW(6)"
                        + " WHERE reply_id = ? AND request_id = ? AND accounted_at IS NULL",
                observedCredits,
                replyId,
                requestId);
        subjects.ensure(batch.ownerType(), batch.ownerId()); // 首触初始化在业务锁事务外（T07 F19）
        return tx.execute(status -> verdictInTx(batch));
    }

    /**
     * 守卫可用轮四条件（§5.5.2-4 2026-11-29 聊天窗口重设计修订；与 checkpoint 同一判断）：
     * status=open AND execution_state=running AND stop_reason IS NULL AND 未过期——
     * terminal/awaiting_permission/waiting_admission 一律拒绝新调用。
     */
    private SettleBatchDO requireUsableRound(String replyId) {
        SettleBatchDO batch = batches
                .findByReplyId(replyId)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_PRECHECK_REQUIRED, HttpStatus.CONFLICT, "轮不存在（未预检）"));
        if ("closed".equals(batch.status())) {
            throw new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "closed 轮不可准入");
        }
        if ("closing".equals(batch.status())) {
            throw new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "closing 轮拒绝新调用");
        }
        if (batch.stopReason() != null) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID,
                    HttpStatus.CONFLICT,
                    "轮次已停止（充值不复活旧轮）：" + batch.stopReason());
        }
        if (!"running".equals(batch.executionState())) {
            // 顶层执行状态非 running（awaiting_permission/waiting_admission/terminal）拒绝新调用
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID,
                    HttpStatus.CONFLICT,
                    "执行状态 " + batch.executionState() + " 拒绝新调用（§5.5.2-4）");
        }
        if (!batch.expiresAt().isAfter(clock.now())) {
            // 过期边界与 RoundService.isUsable 同一口径：expires_at<=now 即过期（P2-3 统一）
            throw new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "open 轮租期已过");
        }
        return batch;
    }

    /**
     * 统一裁决体（F16/F17：准入、观测、checkpoint 三路共用；须在调用方事务内执行）：
     * 主体锁内检查主体状态、实时余额、当前成员周期额度；任一不满足返回停止裁决并标停
     * （主体不活动＝permission_revoked，不抛异常——checkpoint 需要拿到停止原因而非异常）。
     * T03（US-ENT-05/06/17 即时失效）：组织主体轮增读当前成员关系状态——移除/退出
     * （leaving/left）即停轮 permission_revoked，同 reply 后续工具/模型调用经同裁决拒绝；
     * 仅已发出单次模型调用沿快照收尾结算（不走本裁决）。角色变更不停模型轮（member 仍有
     * 消费资格，管理权即时失效由 OrgAccess 逐请求校验承载）。
     */
    public GuardVerdict verdictInTx(SettleBatchDO batch) {
        var subject = subjects.lock(batch.ownerType(), batch.ownerId());
        if (!"active".equals(subject.status())) {
            return stopVerdict(batch, "permission_revoked", BigDecimal.ZERO, null);
        }
        if ("organization".equals(batch.ownerType())) {
            // §7.11 方案 A 延伸（T10 空间-5）：组织 suspended/dissolved → 在途轮新调用守卫停
            List<String> orgStatuses = jdbc.queryForList(
                    "SELECT status FROM business_organization WHERE id = ?",
                    String.class,
                    batch.ownerId());
            if (orgStatuses.isEmpty() || !"active".equals(orgStatuses.get(0))) {
                return stopVerdict(batch, "permission_revoked", BigDecimal.ZERO, null);
            }
            List<String> statuses = jdbc.queryForList(
                    "SELECT status FROM business_membership WHERE organization_id = ?"
                            + " AND account_id = ?",
                    String.class,
                    batch.ownerId(),
                    batch.accountId());
            if (statuses.isEmpty() || !"active".equals(statuses.get(0))) {
                return stopVerdict(batch, "permission_revoked", BigDecimal.ZERO, null);
            }
        }
        BigDecimal lotSum = BigDecimal.ZERO;
        for (var lot : jdbc.query(
                "SELECT remaining, expires_at, status FROM business_credit_lot"
                        + " WHERE owner_type = ? AND owner_id = ?",
                (rs, i) -> Map.entry(rs.getBigDecimal(1), new Object[] {rs.getString(3), rs.getTimestamp(2)}),
                batch.ownerType(),
                batch.ownerId())) {
            boolean active = "active".equals(lot.getValue()[0]);
            var expiresAt = (java.sql.Timestamp) lot.getValue()[1];
            if (active && lot.getKey().signum() > 0
                    && (expiresAt == null || expiresAt.toInstant().isAfter(clock.now()))) {
                lotSum = lotSum.add(lot.getKey());
            }
        }
        BigDecimal effectiveBalance =
                lotSum.subtract(inflightObserved(batch.ownerType(), batch.ownerId(), null, null)).max(BigDecimal.ZERO);

        BigDecimal effectiveQuota = null;
        if ("organization".equals(batch.ownerType())) {
            // 成员额度按当前成员月份求值（§3.3：按当前成员月份求在途观测；跨月旧调用结算到旧周期）
            String currentPeriod = PERIOD_UTC.format(clock.now().atZone(ZoneOffset.UTC));
            var quota = jdbc.query(
                    "SELECT quota_credits - used_credits FROM business_organization_member_quota"
                            + " WHERE organization_id = ? AND account_id = ? AND period = ?",
                    (rs, i) -> rs.getBigDecimal(1),
                    batch.ownerId(),
                    batch.accountId(),
                    currentPeriod);
            BigDecimal remaining = quota.stream().findFirst().orElse(BigDecimal.ZERO);
            BigDecimal inflightMember =
                    inflightObserved("organization", batch.ownerId(), batch.accountId(), currentPeriod);
            effectiveQuota = remaining.subtract(inflightMember).max(BigDecimal.ZERO);
            // 未覆盖一次最低费（§5.5.2-4；T07 账务-5）：该轮尚无已确认应计时才要求额度覆盖
            // 一次最低费——全部由平台承担也可能已有应计（不能以实扣是否大于 0 判断）
            boolean roundHasUsage = batch.accruedCredits().signum() > 0;
            BigDecimal minCharge = roundHasUsage ? BigDecimal.ZERO : minChargeOf(batch);
            if (effectiveQuota.signum() <= 0 || effectiveQuota.compareTo(minCharge) < 0) {
                return stopVerdict(batch, "quota_exhausted", effectiveBalance, effectiveQuota);
            }
        }
        if (effectiveBalance.signum() <= 0) {
            return stopVerdict(batch, "credit_exhausted", effectiveBalance, effectiveQuota);
        }
        return new GuardVerdict(false, null, effectiveBalance, effectiveQuota);
    }

    private GuardVerdict stopVerdict(
            SettleBatchDO batch, String reason, BigDecimal balance, BigDecimal quota) {
        batches.markStopped(batch.replyId(), reason, clock.now());
        return new GuardVerdict(true, reason, balance, quota);
    }

    /** 本主体（或指定成员）尚未记账调用的在途已观测应计合计。
     * F18：成员在途按当前成员月份过滤（period 非空时），旧月在途观测不减新月额度；
     * 主体级在途（余额口径）不按月过滤——余额非按月口径。 */
    private BigDecimal inflightObserved(
            String ownerType, String ownerId, String memberAccountId, String period) {
        String sql = "SELECT COALESCE(SUM(observed_credits), 0) FROM business_gateway_call_record"
                + " WHERE owner_type = ? AND owner_id = ? AND accounted_at IS NULL"
                + " AND status <> 'failed' AND is_billable = 1";
        java.util.List<Object> args = new java.util.ArrayList<>();
        args.add(ownerType);
        args.add(ownerId);
        if (memberAccountId != null) {
            sql += " AND account_id = ?";
            args.add(memberAccountId);
            if (period != null) {
                sql += " AND quota_period = ?";
                args.add(period);
            }
        }
        BigDecimal sum = jdbc.queryForObject(sql, BigDecimal.class, args.toArray());
        return sum == null ? BigDecimal.ZERO : sum;
    }

    /** 主模型最低费（T05：完整价格集结构 models.<主模型>.min_charge；旧平铺结构兼容读）。 */
    private BigDecimal minChargeOf(SettleBatchDO batch) {
        try {
            tools.jackson.databind.JsonNode node =
                    new tools.jackson.databind.ObjectMapper().readTree(batch.pricingSnapshot());
            tools.jackson.databind.JsonNode models = node.path("models");
            if (models.isObject() && !models.isEmpty()) {
                String mainModel = node.path("model_id").isTextual()
                        ? node.path("model_id").asString()
                        : models.propertyNames().iterator().next();
                return new BigDecimal(
                        models.path(mainModel).path("min_charge_credits").asText("0"));
            }
            return new BigDecimal(node.path("min_charge_credits").asText("0"));
        } catch (Exception e) {
            return BigDecimal.ZERO;
        }
    }

    /** 耗尽/资格裁决→网关拒绝码（§5.5.2-5；准入与观测共用）。 */
    public ApiException exhaustionOf(String stopReason) {
        if ("quota_exhausted".equals(stopReason)) {
            return new ApiException(
                    ApiError.BILLING_QUOTA_EXCEEDED, HttpStatus.PAYMENT_REQUIRED, "成员月度额度已耗尽");
        }
        if ("permission_revoked".equals(stopReason)) {
            return new ApiException(
                    ApiError.BILLING_SUBJECT_SUSPENDED, HttpStatus.FORBIDDEN, "计费主体消费准入已暂停");
        }
        return new ApiException(
                ApiError.BILLING_INSUFFICIENT_CREDIT, HttpStatus.PAYMENT_REQUIRED, "有效余额已耗尽");
    }
}
