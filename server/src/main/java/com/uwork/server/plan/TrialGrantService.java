package com.uwork.server.plan;

import com.uwork.server.plan.PlanRepository.PlanVersionRow;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 体验套餐发放（US-PLT-10；P-9）：注册主事务内同事务创建 source='trial' 批次＋active 订阅；
 * 幂等键 trial:account_id（§5.5.1）＋uq_subscription_active 双兜底；发放对象=账号不区分注册方式；
 * 无 published trial 版本时不发放不报错（配置驱动，数值全部来自种子/管理端版本行——DECISION-29 不写死代码）。
 */
@Service
public class TrialGrantService {

    public static final String IDEMPOTENCY_PREFIX = "trial:";

    private final PlanRepository plans;
    private final JdbcTemplate jdbc;
    private final ClockHolder clock;

    public TrialGrantService(PlanRepository plans, JdbcTemplate jdbc, ClockHolder clock) {
        this.plans = plans;
        this.jdbc = jdbc;
        this.clock = clock;
    }

    /** 发放（在注册主事务内调用）：已有 trial 发放（幂等键）则跳过。 */
    public void grantForAccount(String accountId) {
        if (alreadyGranted(accountId)) {
            return;
        }
        PlanVersionRow version = plans.findPublishedTrialVersion().orElse(null);
        if (version == null) {
            return; // 配置驱动：无在售体验套餐不发放不报错
        }
        Instant now = clock.now();
        Instant expiresAt =
                version.validityDays() == null ? null : now.plus(Duration.ofDays(version.validityDays()));
        BigDecimal credits = version.creditsIncluded();
        if (credits == null || credits.signum() <= 0) {
            return;
        }
        String lotId = ShortId.next();
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " status, expires_at, rate_snapshot) VALUES (?, 'account', ?, 'trial', ?, ?,"
                        + " 'active', ?, ?)",
                lotId,
                accountId,
                credits,
                credits,
                expiresAt == null ? null : java.sql.Timestamp.from(expiresAt),
                "{}");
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
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_version_id, status,"
                        + " period_start, period_end, auto_renew) VALUES (?, 'account', ?, ?, 'active', ?, ?, 0)"
                        + " ON DUPLICATE KEY UPDATE id = id",
                ShortId.next(),
                accountId,
                version.id(),
                java.sql.Timestamp.from(now),
                expiresAt == null ? null : java.sql.Timestamp.from(expiresAt));
    }

    /** 发放中批次总量水位（US-PLT-10 界面要点的数据半边）。 */
    public Map<String, Object> trialMetrics() {
        Long activeLots =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_credit_lot WHERE source = 'trial' AND status = 'active'",
                        Long.class);
        BigDecimal grantedCredits =
                jdbc.queryForObject(
                        "SELECT COALESCE(SUM(amount), 0) FROM business_credit_lot WHERE source = 'trial'",
                        BigDecimal.class);
        Long accounts =
                jdbc.queryForObject(
                        "SELECT COUNT(DISTINCT owner_id) FROM business_credit_lot WHERE source = 'trial'",
                        Long.class);
        Map<String, Object> metrics = new HashMap<>();
        metrics.put("active_lots", activeLots == null ? 0 : activeLots);
        metrics.put("granted_credits", grantedCredits == null ? BigDecimal.ZERO : grantedCredits);
        metrics.put("granted_accounts", accounts == null ? 0 : accounts);
        return metrics;
    }

    private boolean alreadyGranted(String accountId) {
        Boolean found =
                jdbc.queryForObject(
                        "SELECT COUNT(*) > 0 FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                        Boolean.class,
                        IDEMPOTENCY_PREFIX + accountId);
        return Boolean.TRUE.equals(found);
    }
}
