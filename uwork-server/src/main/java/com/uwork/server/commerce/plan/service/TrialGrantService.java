package com.uwork.server.commerce.plan.service;

import com.uwork.server.commerce.plan.dao.PlanRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.plan.dao.PlanRepository.PlanRow;
import com.uwork.server.commerce.plan.dao.PlanRepository.PlanSnapshotRow;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/** 注册主事务内按当前在售体验套餐快照发放一次积分与订阅。 */
@Service
public class TrialGrantService {

    public static final String IDEMPOTENCY_PREFIX = "trial:";

    private final PlanRepository plans;
    private final PlanSnapshotService snapshots;
    private final JdbcTemplate jdbc;
    private final ClockHolder clock;

    public TrialGrantService(
            PlanRepository plans,
            PlanSnapshotService snapshots,
            JdbcTemplate jdbc,
            ClockHolder clock) {
        this.plans = plans;
        this.snapshots = snapshots;
        this.jdbc = jdbc;
        this.clock = clock;
    }

    public void grantForAccount(String accountId) {
        if (alreadyGranted(accountId)) {
            return;
        }
        PlanRow trial = plans.findActiveTrial().orElse(null);
        if (trial == null) {
            return;
        }
        PlanSnapshotRow snapshot;
        try {
            snapshot = snapshots.snapshotCurrent(trial.id());
        } catch (ApiException e) {
            if (ApiError.ORDER_INVALID_STATE.equals(e.code())) {
                return;
            }
            throw e;
        }
        BigDecimal credits = snapshot.creditsIncluded();
        if (credits == null || credits.signum() <= 0) {
            return;
        }
        Instant now = clock.now();
        Timestamp startsAt = Timestamp.from(now);
        Timestamp expiresAt = snapshot.validityDays() == null
                ? null
                : Timestamp.from(now.plus(Duration.ofDays(snapshot.validityDays())));
        String lotId = ShortId.next();
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " status, expires_at, rate_snapshot, plan_snapshot_id)"
                        + " VALUES (?, 'account', ?, 'trial', ?, ?, 'active', ?, ?, ?)",
                lotId,
                accountId,
                credits,
                credits,
                expiresAt,
                "{}",
                snapshot.id());
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id, entry_type,"
                        + " delta, balance_after, ref_type, ref_id, rate_version, idempotency_key)"
                        + " VALUES (?, 'account', ?, 'grant', ?, ?, 'trial', ?, 1, ?)",
                lotId,
                accountId,
                credits,
                credits,
                accountId,
                IDEMPOTENCY_PREFIX + accountId);
        jdbc.update(
                "INSERT INTO business_billing_subject (owner_type, owner_id) VALUES ('account', ?)"
                        + " ON DUPLICATE KEY UPDATE owner_id = VALUES(owner_id)",
                accountId);
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_snapshot_id, status,"
                        + " period_start, period_end, auto_renew) VALUES (?, 'account', ?, ?, 'active', ?, ?, 0)"
                        + " ON DUPLICATE KEY UPDATE id = id",
                ShortId.next(),
                accountId,
                snapshot.id(),
                startsAt,
                expiresAt);
    }

    public Map<String, Object> trialMetrics() {
        Long activeLots = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE source = 'trial' AND status = 'active'"
                        + " AND remaining > 0 AND (expires_at IS NULL OR expires_at > NOW(6))",
                Long.class);
        BigDecimal grantedCredits = jdbc.queryForObject(
                "SELECT COALESCE(SUM(amount), 0) FROM business_credit_lot WHERE source = 'trial'",
                BigDecimal.class);
        Long accounts = jdbc.queryForObject(
                "SELECT COUNT(DISTINCT owner_id) FROM business_credit_lot WHERE source = 'trial'",
                Long.class);
        Map<String, Object> metrics = new HashMap<>();
        metrics.put("active_lots", activeLots == null ? 0 : activeLots);
        metrics.put("granted_credits", grantedCredits == null ? BigDecimal.ZERO : grantedCredits);
        metrics.put("granted_accounts", accounts == null ? 0 : accounts);
        return metrics;
    }

    private boolean alreadyGranted(String accountId) {
        Boolean found = jdbc.queryForObject(
                "SELECT COUNT(*) > 0 FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                Boolean.class,
                IDEMPOTENCY_PREFIX + accountId);
        return Boolean.TRUE.equals(found);
    }
}
