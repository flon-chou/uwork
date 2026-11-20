package com.uwork.server.billing;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.billing.SettleBatchRepository.BatchRow;
import com.uwork.server.billing.dto.GuardVerdict;
import com.uwork.server.shared.ClockHolder;
import java.math.BigDecimal;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 统一守卫与耗尽语义（软件设计 §5.5.2-4/5、§5.6）：
 * 实时有效余额＝max(0, 有效 lot 余额−本主体在途已观测应计)；成员有效额度同口径＋未覆盖一次最低费；
 * 任一耗尽→open 轮写 stop_reason；充值不复活已停止旧轮；拿不到守卫结果由调用方按拒绝处理（§5.5.2-5）。
 */
@Service
public class GuardService {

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
        BatchRow batch = requireUsableRound(replyId);
        GuardVerdict verdict = evaluate(batch);
        if (verdict.should_stop()) {
            throw exhaustion(verdict.stop_reason());
        }
        return verdict;
    }

    /** 流式观测更新也触发停止判定（§5.5.2-4）：返回裁决不抛错。 */
    public GuardVerdict observe(String replyId, String requestId, BigDecimal observedCredits) {
        BatchRow batch = batches
                .findByReplyId(replyId)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_PRECHECK_REQUIRED, HttpStatus.CONFLICT, "轮不存在（未预检）"));
        jdbc.update(
                "UPDATE business_gateway_call_record SET observed_credits = ?, observed_at = NOW(6)"
                        + " WHERE reply_id = ? AND request_id = ? AND accounted_at IS NULL",
                observedCredits,
                replyId,
                requestId);
        GuardVerdict verdict = evaluate(batch);
        if (verdict.should_stop()) {
            batches.markStopped(replyId, verdict.stop_reason(), clock.now());
        }
        return verdict;
    }

    private BatchRow requireUsableRound(String replyId) {
        BatchRow batch = batches
                .findByReplyId(replyId)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_PRECHECK_REQUIRED, HttpStatus.CONFLICT, "轮不存在（未预检）"));
        if ("closed".equals(batch.status())) {
            throw new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "closed 轮不可准入");
        }
        if (batch.stopReason() != null) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID,
                    HttpStatus.CONFLICT,
                    "轮次已停止（充值不复活旧轮）：" + batch.stopReason());
        }
        if (batch.expiresAt().isBefore(clock.now())) {
            throw new ApiException(ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "open 轮租期已过");
        }
        return batch;
    }

    /** 主体锁内实时检查＋耗尽标停（§5.5.2-4）。 */
    private GuardVerdict evaluate(BatchRow batch) {
        return tx.execute(status -> {
            var subject = subjects.lock(batch.ownerType(), batch.ownerId());
            if (!"active".equals(subject.status())) {
                throw new ApiException(
                        ApiError.BILLING_SUBJECT_SUSPENDED, HttpStatus.FORBIDDEN, "计费主体消费准入已暂停");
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
                    lotSum.subtract(inflightObserved(batch.ownerType(), batch.ownerId(), null)).max(BigDecimal.ZERO);

            BigDecimal effectiveQuota = null;
            if ("organization".equals(batch.ownerType())) {
                var quota = jdbc.query(
                        "SELECT quota_credits - used_credits FROM business_organization_member_quota"
                                + " WHERE organization_id = ? AND account_id = ? AND period = ?",
                        (rs, i) -> rs.getBigDecimal(1),
                        batch.ownerId(),
                        batch.accountId(),
                        batch.quotaPeriod());
                BigDecimal remaining = quota.stream().findFirst().orElse(BigDecimal.ZERO);
                BigDecimal inflightMember =
                        inflightObserved("organization", batch.ownerId(), batch.accountId());
                effectiveQuota = remaining.subtract(inflightMember).max(BigDecimal.ZERO);
                // 未覆盖一次最低费（§5.5.2-4）：该轮尚无已计费用量时，额度须能覆盖一次最低费
                boolean roundHasUsage = batch.settledCredits().signum() > 0;
                BigDecimal minCharge = roundHasUsage ? BigDecimal.ZERO : minChargeOf(batch);
                if (effectiveQuota.signum() <= 0 || effectiveQuota.compareTo(minCharge) < 0) {
                    return stopVerdict(batch, "quota_exhausted", effectiveBalance, effectiveQuota);
                }
            }
            if (effectiveBalance.signum() <= 0) {
                return stopVerdict(batch, "credit_exhausted", effectiveBalance, effectiveQuota);
            }
            return new GuardVerdict(false, null, effectiveBalance, effectiveQuota);
        });
    }

    private GuardVerdict stopVerdict(
            BatchRow batch, String reason, BigDecimal balance, BigDecimal quota) {
        batches.markStopped(batch.replyId(), reason, clock.now());
        return new GuardVerdict(true, reason, balance, quota);
    }

    /** 本主体（或指定成员）尚未记账调用的在途已观测应计合计。 */
    private BigDecimal inflightObserved(String ownerType, String ownerId, String memberAccountId) {
        String sql = "SELECT COALESCE(SUM(observed_credits), 0) FROM business_gateway_call_record"
                + " WHERE owner_type = ? AND owner_id = ? AND accounted_at IS NULL"
                + " AND status <> 'failed' AND is_billable = 1";
        Object[] args;
        if (memberAccountId == null) {
            args = new Object[] {ownerType, ownerId};
        } else {
            sql += " AND account_id = ?";
            args = new Object[] {ownerType, ownerId, memberAccountId};
        }
        BigDecimal sum = jdbc.queryForObject(sql, BigDecimal.class, args);
        return sum == null ? BigDecimal.ZERO : sum;
    }

    /** 主模型最低费（T05：完整价格集结构 models.<主模型>.min_charge；旧平铺结构兼容读）。 */
    private BigDecimal minChargeOf(BatchRow batch) {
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

    private static ApiException exhaustion(String stopReason) {
        if ("quota_exhausted".equals(stopReason)) {
            return new ApiException(
                    ApiError.BILLING_QUOTA_EXCEEDED, HttpStatus.PAYMENT_REQUIRED, "成员月度额度已耗尽");
        }
        return new ApiException(
                ApiError.BILLING_INSUFFICIENT_CREDIT, HttpStatus.PAYMENT_REQUIRED, "有效余额已耗尽");
    }
}
