package com.uwork.server.identity.organization.service;

import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.TraceContext;
import org.springframework.scheduling.annotation.Scheduled;
import java.time.Instant;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * 邀请到期每日任务（计划 T07；整改 F-08 补实现；§7.4.4 登记口径）：每日将
 * status='pending' AND expires_at&lt;now 置 expired——单 UPDATE，不逐行锁；读取时惰性兜底
 * 保留（InvitationService.requireNotExpired）。有效 pending 口径＝status='pending' AND
 * expires_at&gt;now，席位三数与相关计数同源（OrgAccess.pendingInvitationCount）。
 * 调度白名单＝显式四任务清单（DualProductLineIT，P-6 先例：白名单先扩再装 @Scheduled）。
 * IT 直调 expireDue(now)，不依赖真实调度触发。
 */
@Component
public class InvitationExpiryJob {

    private final JdbcTemplate jdbc;
    private final ClockHolder clock;

    public InvitationExpiryJob(JdbcTemplate jdbc, ClockHolder clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    /** 调度入口（每日 04:05 UTC；§7.4.4 每日任务）。 */
    @Scheduled(cron = "0 5 4 * * *", zone = "UTC")
    public void scheduledExpiry() {
        TraceContext.inJob("InvitationExpiryJob.scheduledExpiry", () -> expireDue(clock.now()));
    }

    /** 到期翻转：单 UPDATE 置 expired，返回翻转行数。 */
    public int expireDue(Instant now) {
        return jdbc.update(
                "UPDATE business_organization_invitation SET status = 'expired'"
                        + " WHERE status = 'pending' AND expires_at < NOW(6)");
    }
}
