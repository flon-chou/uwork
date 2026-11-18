package com.uwork.server.auth;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.audit.AuditService;
import com.uwork.server.shared.ClockHolder;
import java.time.Duration;
import java.time.Instant;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 登录限流（软件设计 §7.5：单账号 5 次/15 分钟锁定；单 IP 20 次/小时）。 */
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

    public void checkIp(String ip) {
        if (audit.countLoginAttemptsFromIp(clock.now().minus(IP_WINDOW), ip) >= IP_ATTEMPT_LIMIT) {
            throw new ApiException(
                    ApiError.AUTH_LOCKED, HttpStatus.TOO_MANY_REQUESTS,
                    "该网络登录尝试过于频繁，请一小时后再试");
        }
    }

    public boolean shouldLockAccount(String accountId) {
        return audit.countDeniedSince(
                        "auth.login", accountId, clock.now().minus(ACCOUNT_FAILURE_WINDOW))
                >= ACCOUNT_FAILURE_LIMIT;
    }
}
