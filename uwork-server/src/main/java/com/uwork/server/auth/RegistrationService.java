package com.uwork.server.auth;

import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.auth.RegistrationTicketRepository.TicketRow;
import com.uwork.server.auth.dto.AuthSessionResponse;
import com.uwork.server.audit.AuditService;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.PasswordHasher;
import com.uwork.server.shared.ShortId;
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
    private final com.uwork.server.plan.TrialGrantService trialGrants;

    public RegistrationService(
            AccountRepository accounts,
            VerificationCodeService verificationCodes,
            HumanVerificationService humanVerification,
            SessionService sessions,
            AuditService audit,
            AuthConfigService authConfig,
            ClockHolder clock,
            com.uwork.server.plan.TrialGrantService trialGrants) {
        this.accounts = accounts;
        this.verificationCodes = verificationCodes;
        this.humanVerification = humanVerification;
        this.sessions = sessions;
        this.audit = audit;
        this.authConfig = authConfig;
        this.clock = clock;
        this.trialGrants = trialGrants;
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
        Instant now = clock.now();
        accounts.insert(
                accountId, normalized, passwordHash, localPart(normalized), Timestamp.from(now));
        // 体验套餐发放挂点（阶段 1 P-7 预留位落地；US-CLI-44/US-PLT-10）：同事务、幂等、配置驱动
        trialGrants.grantForAccount(accountId);
        verificationCodes.consume(ticket);
        audit.append(
                "account.registered",
                accountId,
                ip,
                Map.of("channel", "email_code", "ip", ip == null ? "" : ip));
        return sessions.issue(accountId, 1);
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
