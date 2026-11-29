package com.uwork.server.identity.account.service;

import com.uwork.server.identity.account.dao.AccountRepository;
import com.uwork.server.identity.account.dao.AuthSessionRepository;
import com.uwork.server.identity.account.dao.RegistrationTicketRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.dao.AccountRepository.AccountRow;
import com.uwork.server.identity.account.dao.RegistrationTicketRepository.TicketRow;
import com.uwork.server.common.AuditPort;
import com.uwork.server.platform.mail.service.MailConfigService;
import com.uwork.server.platform.mail.model.MailMessage;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.PasswordHasher;
import com.uwork.server.common.ShortId;
import com.uwork.server.common.Tokens;
import cn.hutool.crypto.digest.DigestUtil;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Duration;
import java.util.Base64;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 找回密码（US-CLI-03；软件设计 §7.6：一次性链接 30 分钟、哈希存储、旧 refresh 全失效、防枚举）。 */
@Service
public class PasswordResetService {

    static final Duration RESET_LINK_TTL = Duration.ofMinutes(30);

    private static final SecureRandom RANDOM = new SecureRandom();

    private final AccountRepository accounts;
    private final RegistrationTicketRepository tickets;
    private final AuthSessionRepository sessions;
    private final AuditPort audit;
    private final MailConfigService mailSender;
    private final ClockHolder clock;
    private final HumanVerificationService humanVerification;

    public PasswordResetService(
AccountRepository accounts,
            RegistrationTicketRepository tickets,
            AuthSessionRepository sessions,
            AuditPort audit,
            MailConfigService mailSender,
            ClockHolder clock,
            HumanVerificationService humanVerification) {
        this.accounts = accounts;
        this.tickets = tickets;
        this.sessions = sessions;
        this.audit = audit;
        this.mailSender = mailSender;
        this.clock = clock;
        this.humanVerification = humanVerification;
    }

    public boolean requestReset(String email, String ip, String humanVerificationToken) {
        String normalized = RegistrationService.normalize(email);
        RegistrationService.assertEmailFormat(normalized);
        AccountRow account = accounts.findByEmail(normalized).orElse(null);
        if (account == null) {
            return false;
        }
        byte[] tokenBytes = new byte[32];
        RANDOM.nextBytes(tokenBytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(tokenBytes);
        // T12：找回入口服务端 Siteverify（hostname/action 绑定；摘要入票据防并发重复证明）
        String hvDigest = humanVerification.verifyAndDigest("password_reset",
                humanVerificationToken, ip);
        tickets.insertTicket(
                "password_reset",
                ShortId.next(),
                DigestUtil.sha256Hex(token),
                normalized,
                "{}",
                Timestamp.from(clock.now().plus(RESET_LINK_TTL)),
                hvDigest);
        mailSender.send(
                new MailMessage(
                        normalized,
                        "UWork 密码重置",
                        "请使用以下一次性令牌重置密码（30 分钟内有效）：\n" + token));
        audit.append("auth.password_reset_requested", account.id(), ip, Map.of());
        return true;
    }

    @Transactional
    public void confirmReset(String token, String newPassword, String ip) {
        TicketRow ticket =
                tickets
                        .findByTokenHash("password_reset", DigestUtil.sha256Hex(token))
                        .orElseThrow(this::invalidToken);
        if (ticket.expiresAt().toInstant().isBefore(clock.now())) {
            throw invalidToken();
        }
        String passwordHash = PasswordHasher.encode(newPassword);
        AccountRow account =
                accounts
                        .findByEmail(ticket.target())
                        .orElseThrow(this::invalidToken);
        accounts.updatePasswordAndBumpPolicy(account.id(), passwordHash);
        sessions.revokeAllForAccount(account.id(), clock.now());
        tickets.consume(ticket.id());
        audit.append("auth.password_reset", account.id(), ip, Map.of());
    }

    private ApiException invalidToken() {
        return new ApiException(
                ApiError.AUTH_RESET_TOKEN_INVALID, HttpStatus.BAD_REQUEST, "重置链接无效或已过期");
    }
}
