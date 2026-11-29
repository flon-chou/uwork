package com.uwork.server.commerce.billing.service;

import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * 正向积分调整（US-PLT-16；§5.3/§5.5.3 Q-6 裁定口径）：仅正向（compensation 补偿批次＋adjust 流水，
 * 同事务）；非正向或主体不存在拒绝 ADJUSTMENT_INVALID；不改历史流水（UPDATE/DELETE 触发器拦截为既有红验）。
 */
@Service
public class AdjustmentService {

    private final JdbcTemplate jdbc;
    private final OperatorAuditWriter audit;
    private final ClockHolder clock;

    public AdjustmentService(JdbcTemplate jdbc, OperatorAuditWriter audit, ClockHolder clock) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.clock = clock;
    }

    @Transactional
    public Map<String, Object> adjust(
            String ownerType, String ownerId, BigDecimal credits, String reason, String idempotencyKey) {
        if (credits == null || credits.signum() <= 0) {
            throw new ApiException(
                    ApiError.ADJUSTMENT_INVALID, HttpStatus.BAD_REQUEST, "调整仅允许正向（>0）");
        }
        if (!"account".equals(ownerType) && !"organization".equals(ownerType)) {
            throw new ApiException(
                    ApiError.ADJUSTMENT_INVALID, HttpStatus.BAD_REQUEST, "owner_type 仅允许 account/organization");
        }
        Integer subject = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_billing_subject WHERE owner_type = ? AND owner_id = ?",
                Integer.class, ownerType, ownerId);
        if (subject == null || subject == 0) {
            throw new ApiException(
                    ApiError.ADJUSTMENT_INVALID, HttpStatus.NOT_FOUND, "计费主体不存在：" + ownerType + "/" + ownerId);
        }
        String key = idempotencyKey == null || idempotencyKey.isBlank()
                ? "adjust:" + ownerType + ":" + ownerId + ":" + clock.now().toEpochMilli()
                : idempotencyKey;
        Integer existing = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                Integer.class, key);
        if (existing != null && existing > 0) {
            throw new ApiException(
                    ApiError.ADJUSTMENT_INVALID, HttpStatus.CONFLICT, "调整幂等键已使用：" + key);
        }
        Instant now = clock.now();
        String lotId = ShortId.next();
        // compensation 批次（§5.3 Q-6：source='compensation'）
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " status, expires_at, rate_snapshot) VALUES (?, ?, ?, 'compensation', ?, ?,"
                        + " 'active', ?, ?)",
                lotId, ownerType, ownerId, credits, credits,
                java.sql.Timestamp.from(now.plus(Duration.ofDays(365))), "{}");
        // adjust 流水（entry_type='adjust'）
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id, entry_type,"
                        + " delta, balance_after, ref_type, ref_id, rate_version, idempotency_key)"
                        + " VALUES (?, ?, ?, 'adjust', ?, (SELECT COALESCE(SUM(remaining), 0) FROM"
                        + " business_credit_lot WHERE owner_type = ? AND owner_id = ? AND status = 'active'),"
                        + " 'adjustment', ?, 1, ?)",
                lotId, ownerType, ownerId, credits, ownerType, ownerId, lotId, key);
        audit.write(
                "admin.billing.adjusted",
                "billing_subject",
                ownerType + "/" + ownerId,
                null,
                Map.of("credits", credits, "lot_id", lotId,
                        "reason", reason == null ? "" : reason));
        return Map.of("lot_id", lotId, "credits", credits, "idempotency_key", key);
    }
}
