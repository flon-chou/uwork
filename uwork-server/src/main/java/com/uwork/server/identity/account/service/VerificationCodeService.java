package com.uwork.server.identity.account.service;

import com.uwork.server.identity.account.dao.RegistrationTicketRepository;
import cn.hutool.crypto.digest.DigestUtil;
import cn.hutool.json.JSONUtil;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.model.RegistrationTicketDO;
import com.uwork.server.platform.mail.service.MailConfigService;
import com.uwork.server.platform.mail.model.MailMessage;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 邮箱验证码：发送限流与校验（软件设计 §7.3.1：6 位/5 分钟/60s 冷却/单邮箱 10 次每日）。 */
@Service
public class VerificationCodeService {

    static final int CODE_LENGTH = 6;
    static final Duration CODE_TTL = Duration.ofMinutes(5);
    static final Duration TICKET_TTL = Duration.ofMinutes(30);
    static final Duration RESEND_COOLDOWN = Duration.ofSeconds(60);
    static final int DAILY_LIMIT = 10;
    static final int MAX_ATTEMPTS = 5;

    private static final SecureRandom RANDOM = new SecureRandom();

    private final RegistrationTicketRepository tickets;
    private final MailConfigService mailSender;
    private final ClockHolder clock;

    public VerificationCodeService(
            RegistrationTicketRepository tickets, MailConfigService mailSender, ClockHolder clock) {
        this.tickets = tickets;
        this.mailSender = mailSender;
        this.clock = clock;
    }

    public void sendEmailCode(String normalizedEmail, String humanVerificationDigest) {
        Instant now = clock.now();
        if (tickets.hasRecentRequest(
                "email_code", normalizedEmail, Timestamp.from(now.minus(RESEND_COOLDOWN)))) {
            throw new ApiException(
                    ApiError.VERIFICATION_CODE_RATE_LIMITED, HttpStatus.TOO_MANY_REQUESTS,
                    "验证码发送过于频繁，请稍后再试");
        }
        if (tickets.countCreatedSince(
                        "email_code",
                        normalizedEmail,
                        Timestamp.from(now.truncatedTo(ChronoUnit.DAYS)))
                >= DAILY_LIMIT) {
            throw new ApiException(
                    ApiError.VERIFICATION_CODE_RATE_LIMITED, HttpStatus.TOO_MANY_REQUESTS,
                    "今日验证码发送次数已达上限");
        }
        String code = "%06d".formatted(RANDOM.nextInt(1_000_000));
        Instant expiresAt = now.plus(TICKET_TTL);
        try {
            tickets.insertTicket(
                    "email_code",
                    ShortId.next(),
                    DigestUtil.sha256Hex(code),
                    normalizedEmail,
                    JSONUtil.toJsonStr(
                            JSONUtil.createObj()
                                    .set("code_expires_at", now.plus(CODE_TTL).toString())),
                    Timestamp.from(expiresAt),
                    humanVerificationDigest);
        } catch (org.springframework.dao.DataIntegrityViolationException e) {
            // T12：同证明并发重复使用——uq_reg_ticket_hv 唯一键兜底，显式拒绝不双发
            throw new ApiException(
                    ApiError.HUMAN_VERIFICATION_REQUIRED, HttpStatus.BAD_REQUEST,
                    "人机验证证明已被使用");
        }
        mailSender.send(
                new MailMessage(
                        normalizedEmail,
                        "UWork 邮箱验证码",
                        "您的验证码是 " + code + "，5 分钟内有效。若非本人操作请忽略本邮件。"));
    }

    /** 校验验证码（不消费票据；注册事务成功后由调用方 consume）。 */
    public RegistrationTicketDO verifyEmailCode(String normalizedEmail, String code) {
        RegistrationTicketDO ticket =
                tickets
                        .findLatestUnconsumed("email_code", normalizedEmail)
                        .orElseThrow(
                                () ->
                                        new ApiException(
                                                ApiError.VERIFICATION_CODE_INVALID,
                                                HttpStatus.BAD_REQUEST,
                                                "验证码错误或已过期"));
        if (ticket.attemptCount() >= MAX_ATTEMPTS) {
            tickets.consumeIndependent(ticket.id());
            throw new ApiException(
                    ApiError.VERIFICATION_CODE_INVALID, HttpStatus.BAD_REQUEST,
                    "验证码错误或已过期");
        }
        Instant codeExpiresAt =
                Instant.parse(
                        JSONUtil.parseObj(ticket.payload()).getStr("code_expires_at"));
        boolean codeMatches = DigestUtil.sha256Hex(code).equals(ticket.tokenHash());
        boolean notExpired = codeExpiresAt.isAfter(clock.now());
        if (!codeMatches) {
            // F03：失败计数独立短事务提交，不随注册事务回滚（软件设计 §7.3.1 T02 登记）
            int attempts = tickets.bumpAttemptsIndependent(ticket.id());
            if (attempts >= MAX_ATTEMPTS) {
                tickets.consumeIndependent(ticket.id());
            }
            throw new ApiException(
                    ApiError.VERIFICATION_CODE_INVALID, HttpStatus.BAD_REQUEST, "验证码错误或已过期");
        }
        if (!notExpired) {
            throw new ApiException(
                    ApiError.VERIFICATION_CODE_INVALID, HttpStatus.BAD_REQUEST, "验证码错误或已过期");
        }
        return ticket;
    }

    public void consume(RegistrationTicketDO ticket) {
        tickets.consume(ticket.id());
    }
}
