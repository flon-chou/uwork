package com.uwork.server.identity.account.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.audit.AuditService;
import com.uwork.server.common.ClockHolder;
import java.time.Duration;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 登录限流（软件设计 §7.5：单账号 5 次/15 分钟锁定；单 IP 20 次/小时）。
 * 公共登录与运营登录同口径（§7.10）：IP 计数按入口分别统计（审计 action 随入口），
 * 账号失败锁定按两入口合计——同一密码面，换入口不清零。
 */
@Service
public class LoginRateLimiter {

    static final int ACCOUNT_FAILURE_LIMIT = 5;
    static final Duration ACCOUNT_FAILURE_WINDOW = Duration.ofMinutes(15);
    static final int IP_ATTEMPT_LIMIT = 20;
    static final Duration IP_WINDOW = Duration.ofHours(1);

    private final AuditService audit;
    private final ClockHolder clock;

    public LoginRateLimiter(AuditService audit, ClockHolder clock) {
        this.audit = audit;
        this.clock = clock;
    }

    /** 入口 IP 限流：按登录入口（审计 action）分别计数。 */
    public void checkIp(String ip, String auditAction) {
        if (audit.countLoginAttemptsFromIp(auditAction, clock.now().minus(IP_WINDOW), ip)
                >= IP_ATTEMPT_LIMIT) {
            throw new ApiException(
                    ApiError.AUTH_LOCKED, HttpStatus.TOO_MANY_REQUESTS,
                    "该网络登录尝试过于频繁，请一小时后再试");
        }
    }

    /** 账号失败锁定：两入口失败合计。 */
    public boolean shouldLockAccount(String accountId) {
        return audit.countLoginDeniedSince(accountId, clock.now().minus(ACCOUNT_FAILURE_WINDOW))
                >= ACCOUNT_FAILURE_LIMIT;
    }
}
