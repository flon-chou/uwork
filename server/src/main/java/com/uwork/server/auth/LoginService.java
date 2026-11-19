package com.uwork.server.auth;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.auth.AccountRepository.AccountRow;
import com.uwork.server.auth.dto.AuthSessionResponse;
import com.uwork.server.audit.AuditService;
import com.uwork.server.mail.MailConfigService;
import com.uwork.server.mail.MailMessage;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.PasswordHasher;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 密码登录（US-CLI-02；软件设计 §7.5：防枚举文案、锁定与审计；email_password 恒开常量）。 */
@Service
public class LoginService {

    static final String GENERIC_CREDENTIALS_ERROR = "邮箱或密码错误";

    private final AccountRepository accounts;
    private final SessionService sessions;
    private final AuditService audit;
    private final LoginRateLimiter rateLimiter;
    private final MailConfigService mailSender;
    private final ClockHolder clock;

    public LoginService(
            AccountRepository accounts,
            SessionService sessions,
            AuditService audit,
            LoginRateLimiter rateLimiter,
            MailConfigService mailSender,
            ClockHolder clock) {
        this.accounts = accounts;
        this.sessions = sessions;
        this.audit = audit;
        this.rateLimiter = rateLimiter;
        this.mailSender = mailSender;
        this.clock = clock;
    }

    public AuthSessionResponse login(String email, String password, String ip) {
        String normalized = RegistrationService.normalize(email);
        RegistrationService.assertEmailFormat(normalized);
        rateLimiter.checkIp(ip);
        AccountRow account = accounts.findByEmail(normalized).orElse(null);
        if (account == null) {
            audit.appendDenied("auth.login", normalized, ip, Map.of("reason", "no_account"));
            throw new ApiException(
                    ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED,
                    GENERIC_CREDENTIALS_ERROR);
        }
        if ("locked".equals(account.status())) {
            Instant lockedUntil =
                    account.lockedUntil() == null ? Instant.EPOCH : account.lockedUntil().toInstant();
            if (lockedUntil.isAfter(clock.now())) {
                long minutes = Duration.between(clock.now(), lockedUntil).toMinutes() + 1;
                throw new ApiException(
                        ApiError.AUTH_LOCKED, HttpStatus.LOCKED,
                        "失败次数过多，账号已临时锁定，请约 " + minutes + " 分钟后再试");
            }
            accounts.unlock(account.id());
        }
        if (account.passwordHash() == null) {
            audit.appendDenied(
                    "auth.login", account.id(), ip, Map.of("reason", "no_password"));
            throw new ApiException(
                            ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED,
                            GENERIC_CREDENTIALS_ERROR)
                    .withProperty("set_password_guidance", true);
        }
        if (!"active".equals(account.status())) {
            audit.appendDenied(
                    "auth.login", account.id(), ip, Map.of("reason", account.status()));
            throw new ApiException(
                    ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED,
                    GENERIC_CREDENTIALS_ERROR);
        }
        if (!PasswordHasher.verify(password, account.passwordHash())) {
            audit.appendDenied("auth.login", account.id(), ip, Map.of("reason", "bad_password"));
            if (rateLimiter.shouldLockAccount(account.id())) {
                accounts.lock(account.id(), clock.now().plus(LoginRateLimiter.ACCOUNT_FAILURE_WINDOW));
                audit.append(
                        "auth.locked",
                        account.id(),
                        ip,
                        Map.of("window_minutes",
                                LoginRateLimiter.ACCOUNT_FAILURE_WINDOW.toMinutes()));
                mailSender.send(
                        new MailMessage(
                                normalized,
                                "UWork 账号锁定通知",
                                "您的账号因连续登录失败已临时锁定 15 分钟。若非本人操作请尽快通过已验证邮箱找回密码。"));
                throw new ApiException(
                        ApiError.AUTH_LOCKED, HttpStatus.LOCKED,
                        "失败次数过多，账号已临时锁定 15 分钟");
            }
            throw new ApiException(
                    ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED,
                    GENERIC_CREDENTIALS_ERROR);
        }
        audit.append("auth.login", account.id(), ip, Map.of("method", "email_password"));
        return sessions.issue(account.id(), account.policyVersion());
    }
}
