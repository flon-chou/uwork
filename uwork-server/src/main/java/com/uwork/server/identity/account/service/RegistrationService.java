package com.uwork.server.identity.account.service;

import com.uwork.server.commerce.plan.service.TrialGrantService;
import com.uwork.server.identity.account.dao.AccountRepository;
import com.uwork.server.identity.account.dao.RegistrationTicketRepository;
import com.uwork.server.identity.organization.service.InvitationService;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.dao.RegistrationTicketRepository.TicketRow;
import com.uwork.server.identity.account.dto.AuthSessionResponse;
import com.uwork.server.audit.AuditService;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.PasswordHasher;
import com.uwork.server.common.ShortId;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 邮箱注册主路径（US-CLI-01；软件设计 §7.3.1：验证码→密码→同事务建号+会话+审计＋体验套餐发放挂点）。 */
@Service
public class RegistrationService {

    private final AccountRepository accounts;
    private final VerificationCodeService verificationCodes;
    private final HumanVerificationService humanVerification;
    private final SessionService sessions;
    private final AuditService audit;
    private final AuthConfigService authConfig;
    private final ClockHolder clock;
    private final com.uwork.server.commerce.plan.service.TrialGrantService trialGrants;
    private final InvitationService invitations;

    public RegistrationService(
            AccountRepository accounts,
            VerificationCodeService verificationCodes,
            HumanVerificationService humanVerification,
            SessionService sessions,
            AuditService audit,
            AuthConfigService authConfig,
            ClockHolder clock,
            com.uwork.server.commerce.plan.service.TrialGrantService trialGrants,
            InvitationService invitations) {
        this.accounts = accounts;
        this.verificationCodes = verificationCodes;
        this.humanVerification = humanVerification;
        this.sessions = sessions;
        this.audit = audit;
        this.authConfig = authConfig;
        this.clock = clock;
        this.trialGrants = trialGrants;
        this.invitations = invitations;
    }

    public void requestCode(String email, String ip, String humanVerificationToken) {
        String normalized = normalize(email);
        assertEmailFormat(normalized);
        checkRegistrationOpen(normalized);
        if (accounts.existsByEmail(normalized)) {
            audit.appendDenied(
                    "account.register_denied", normalized, ip, Map.of("reason", "email_taken"));
            throw new ApiException(
                    ApiError.ACCOUNT_EMAIL_TAKEN, HttpStatus.CONFLICT, "该邮箱已注册，请直接登录或找回密码");
        }
        // T12：请求码入口服务端 Siteverify（hostname/action 绑定；摘要入票据防并发重复证明）
        String hvDigest = humanVerification.verifyAndDigest("register_request_code",
                humanVerificationToken, ip);
        verificationCodes.sendEmailCode(normalized, hvDigest);
    }

    @Transactional
    public AuthSessionResponse register(String email, String code, String password, String ip) {
        String normalized = normalize(email);
        assertEmailFormat(normalized);
        checkRegistrationOpen(normalized);
        if (accounts.existsByEmail(normalized)) {
            audit.appendDenied(
                    "account.register_denied", normalized, ip, Map.of("reason", "email_taken"));
            throw new ApiException(
                    ApiError.ACCOUNT_EMAIL_TAKEN, HttpStatus.CONFLICT, "该邮箱已注册，请直接登录或找回密码");
        }
        TicketRow ticket = verificationCodes.verifyEmailCode(normalized, code);
        String passwordHash = PasswordHasher.encode(password);
        String accountId = ShortId.next();
        String displayName = localPart(normalized);
        Instant now = clock.now();
        accounts.insert(
                accountId, normalized, passwordHash, displayName, Timestamp.from(now));
        // 体验套餐发放挂点（阶段 1 P-7 预留位落地；US-CLI-44/US-PLT-10）：同事务、幂等、配置驱动
        trialGrants.grantForAccount(accountId);
        verificationCodes.consume(ticket);
        audit.append(
                "account.registered",
                accountId,
                ip,
                Map.of("channel", "email_code", "ip", ip == null ? "" : ip));
        return sessions.issue(accountId, displayName, 1, SessionPrincipal.CHANNEL_USER);
    }

    /**
     * 一步建号（计划 T04；§7.4.2；US-CLI-04 云端侧）：邀请 token＋密码，同事务建号
     * （email_verified_at=now——邀请即邮箱证明）＋membership(active)＋邀请 accepted＋签发会话；
     * 免验证码；**不受开放注册开关限制**（建号授权来自组织邀请）；失败整体回滚不留半账号。
     * 邀请路径不发自助体验套餐（个人批次面阶段 5；歧义处置留痕于 T04 提交）。
     */
    @Transactional
    public AuthSessionResponse registerInvited(String token, String password, String ip) {
        Map<String, Object> invitation =
                invitations.resolveForRegistration(token); // 404/到期惰性兜底/非 pending
        String invitedEmail = String.valueOf(invitation.get("invited_email"));
        if (accounts.existsByEmail(invitedEmail)) {
            throw new ApiException(
                    ApiError.ACCOUNT_EMAIL_TAKEN,
                    HttpStatus.CONFLICT,
                    "该邮箱已注册，请登录后在客户端接受邀请");
        }
        PasswordHasher.validateStrength(password);
        String passwordHash = PasswordHasher.encode(password);
        String accountId = ShortId.next();
        String displayName = localPart(invitedEmail);
        Instant now = clock.now();
        accounts.insert(
                accountId,
                invitedEmail,
                passwordHash,
                displayName,
                Timestamp.from(now)); // verifiedAt=now
        invitations.bindRegisteredMember(
                String.valueOf(invitation.get("id")),
                String.valueOf(invitation.get("organization_id")),
                accountId,
                String.valueOf(invitation.get("role"))); // 席位满抛 ORG_SEAT_FULL→整体回滚
        audit.append(
                "account.registered_invited",
                accountId,
                ip,
                Map.of(
                        "channel", "invitation",
                        "organization_id", String.valueOf(invitation.get("organization_id")),
                        "ip", ip == null ? "" : ip));
        AuthSessionResponse session =
                sessions.issue(accountId, displayName, 1, SessionPrincipal.CHANNEL_USER);
        try {
            invitations.sendWelcomeMail(invitedEmail); // 欢迎邮件补发不阻塞流程（§7.4.2）
        } catch (Exception ignored) {
            // 投递失败不回滚建号（EMAIL_SEND_FAILED 语义由邮件管道另行审计）
        }
        return session;
    }

    private void checkRegistrationOpen(String normalized) {
        Map<String, Object> body = authConfig.load().body();
        JSONObject registration =
                JSONUtil.parseObj(JSONUtil.toJsonStr(body.get("registration")));
        if (!registration.getBool("open_registration", true)) {
            throw new ApiException(
                    ApiError.REGISTRATION_CLOSED, HttpStatus.FORBIDDEN, "平台已关闭开放注册");
        }
        JSONArray allowlist = registration.getJSONArray("email_domain_allowlist");
        if (allowlist != null && !allowlist.isEmpty()) {
            String domain = normalized.substring(normalized.indexOf('@') + 1);
            boolean allowed = false;
            for (Object item : allowlist) {
                if (domain.equalsIgnoreCase(String.valueOf(item))) {
                    allowed = true;
                    break;
                }
            }
            if (!allowed) {
                throw new ApiException(
                        ApiError.REGISTRATION_DOMAIN_BLOCKED, HttpStatus.FORBIDDEN,
                        "该邮箱域名不在可注册白名单内");
            }
        }
    }

    static String normalize(String email) {
        return email == null ? "" : email.strip().toLowerCase();
    }

    /** 归一后格式兜底（前端即时报错为第一道；服务端 400 不携带错误码，软件设计 §7.8 未登记该分支）。 */
    static void assertEmailFormat(String normalized) {
        if (!normalized.matches("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")) {
            throw new ApiException(null, HttpStatus.BAD_REQUEST, "邮箱格式非法");
        }
    }

    private static String localPart(String normalizedEmail) {
        int at = normalizedEmail.indexOf('@');
        return at > 0 ? normalizedEmail.substring(0, at) : normalizedEmail;
    }
}
