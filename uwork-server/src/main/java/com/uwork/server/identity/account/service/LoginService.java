package com.uwork.server.identity.account.service;

import com.uwork.server.identity.account.dao.AccountRepository;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.dao.AccountRepository.AccountRow;
import com.uwork.server.identity.account.dto.AuthSessionResponse;
import com.uwork.server.common.AuditPort;
import com.uwork.server.platform.mail.service.MailConfigService;
import com.uwork.server.platform.mail.model.MailMessage;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.PasswordHasher;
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
    private final AuditPort audit;
    private final LoginRateLimiter rateLimiter;
    private final MailConfigService mailSender;
    private final ClockHolder clock;

    public LoginService(
            AccountRepository accounts,
            SessionService sessions,
            AuditPort audit,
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

    /** 公共登录：签发 user 会话域（管理端接口不接受本域会话，软件设计 §7.10）。 */
    public AuthSessionResponse login(String email, String password, String ip) {
        AccountRow account = authenticate(email, password, ip, AuditPort.AUDIT_LOGIN);
        audit.append(
                AuditPort.AUDIT_LOGIN, account.id(), ip, Map.of("method", "email_password"));
        return sessions.issue(
                account.id(), account.displayName(), account.policyVersion(), SessionPrincipal.CHANNEL_USER);
    }

    /**
     * 凭据校验（公共登录与运营登录共用，软件设计 §7.5）：邮箱归一、入口 IP 限流、账号锁定、
     * 密码校验与失败锁定；失败一律 401／423 并落 denied 审计（审计 action 与 IP 限流按入口，
     * 账号失败锁定两入口合计）。成功返回账号行，由调用方按入口写成功审计并签发对应会话域。
     */
    AccountRow authenticate(String email, String password, String ip, String auditAction) {
        String normalized = RegistrationService.normalize(email);
        RegistrationService.assertEmailFormat(normalized);
        rateLimiter.checkIp(ip, auditAction);
        AccountRow account = accounts.findByEmail(normalized).orElse(null);
        if (account == null) {
            audit.appendDenied(auditAction, normalized, ip, Map.of("reason", "no_account"));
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
            audit.appendDenied(auditAction, account.id(), ip, Map.of("reason", "no_password"));
            throw new ApiException(
                            ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED,
                            GENERIC_CREDENTIALS_ERROR)
                    .withProperty("set_password_guidance", true);
        }
        if (!"active".equals(account.status())) {
            audit.appendDenied(auditAction, account.id(), ip, Map.of("reason", account.status()));
            throw new ApiException(
                    ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED,
                    GENERIC_CREDENTIALS_ERROR);
        }
        if (!PasswordHasher.verify(password, account.passwordHash())) {
            audit.appendDenied(auditAction, account.id(), ip, Map.of("reason", "bad_password"));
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
        return account;
    }
}
