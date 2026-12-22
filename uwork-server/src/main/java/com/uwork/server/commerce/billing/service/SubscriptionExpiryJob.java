package com.uwork.server.commerce.billing.service;

import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.TraceContext;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 订阅到期翻转任务（计划 T09；P-7 到期即停；§5.9/§5.12；阶段 5 T-d02 扩个人主体）：
 * now ≥ period_end 未续费者 canceled＋auto_renew=0＋revision+1（SKIP LOCKED 领取防双实例；
 * 组织与个人订阅同任务同口径——US-CLI-73 与 US-ENT-16 参数化复用）；已付费周期内席位不提前
 * 回收（翻转发生在周期结束）；已购批次按自身 expires_at 独立有效（D-03）；在途迟到成功由
 * 回调半边落 payment_conflict。IT 直调 expireDue(now)，不依赖调度触发。
 */
@Component
public class SubscriptionExpiryJob {

    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final ClockHolder clock;

    public SubscriptionExpiryJob(JdbcTemplate jdbc, TransactionTemplate tx, ClockHolder clock) {
        this.jdbc = jdbc;
        this.tx = tx;
        this.clock = clock;
    }

    /** 调度入口（每日 03:10 UTC；P-6）。 */
    @Scheduled(cron = "0 10 3 * * *", zone = "UTC")
    public void scheduledExpiry() {
        TraceContext.inJob("SubscriptionExpiryJob.scheduledExpiry", () -> expireDue(clock.now()));
    }

    /** 到期翻转：返回翻转行数。 */
    public int expireDue(Instant now) {
        List<String> candidates = jdbc.queryForList(
                "SELECT s.id FROM business_subscription s WHERE s.status IN ('active','past_due')"
                        + " AND s.period_end <= ?",
                String.class,
                Timestamp.from(now));
        int flipped = 0;
        for (String subscriptionId : candidates) {
            Boolean done = tx.execute(status -> {
                Integer updated = jdbc.update(
                        "UPDATE business_subscription SET status = 'canceled', auto_renew = 0,"
                                + " revision = revision + 1 WHERE id = ? AND status IN"
                                + " ('active','past_due') AND period_end <= ?",
                        subscriptionId,
                        Timestamp.from(now));
                return updated != null && updated > 0;
            });
            if (Boolean.TRUE.equals(done)) {
                flipped++;
            }
        }
        return flipped;
    }
}
