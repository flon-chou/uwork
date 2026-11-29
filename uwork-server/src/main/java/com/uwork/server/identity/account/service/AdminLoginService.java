package com.uwork.server.identity.account.service;

import com.uwork.server.identity.account.dao.AccountRepository;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.dao.AccountRepository.AccountRow;
import com.uwork.server.identity.account.dto.AuthSessionResponse;
import com.uwork.server.audit.AuditService;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 运营登录（软件设计 §7.8/§7.10；运营端双入口计划 T2）：独立运营登录端点的凭据与角色校验，
 * 成功签发**会话域 admin** 的稳定会话——管理端接口只认本域，公共登录方式取得的会话不再可用。
 *
 * <p>凭据校验、账号锁定与限流口径复用 {@link LoginService#authenticate}（审计 action 随入口）；
 * 凭据有效但非 operator → 403 ADMIN_FORBIDDEN（不签发会话）。
 */
@Service
public class AdminLoginService {

    static final String OPERATOR_ROLE = "operator";

    private final LoginService logins;
    private final AccountRepository accounts;
    private final SessionService sessions;
    private final AuditService audit;

    public AdminLoginService(
            LoginService logins,
            AccountRepository accounts,
            SessionService sessions,
            AuditService audit) {
        this.logins = logins;
        this.accounts = accounts;
        this.sessions = sessions;
        this.audit = audit;
    }

    public AuthSessionResponse login(String email, String password, String ip) {
        AccountRow account =
                logins.authenticate(email, password, ip, AuditService.AUDIT_ADMIN_LOGIN);
        if (!OPERATOR_ROLE.equals(accounts.findPlatformRole(account.id()))) {
            // 不暴露角色以外信息；该次尝试同样落 denied 审计（计入运营入口的 IP 限流）
            audit.appendDenied(
                    AuditService.AUDIT_ADMIN_LOGIN,
                    account.id(),
                    ip,
                    Map.of("reason", "not_operator"));
            throw new ApiException(
                    ApiError.ADMIN_FORBIDDEN, HttpStatus.FORBIDDEN, "仅平台运营可登录运营入口");
        }
        audit.append(
                AuditService.AUDIT_ADMIN_LOGIN,
                account.id(),
                ip,
                Map.of("method", "email_password"));
        return sessions.issue(
                account.id(),
                account.displayName(),
                account.policyVersion(),
                SessionPrincipal.CHANNEL_ADMIN);
    }
}
