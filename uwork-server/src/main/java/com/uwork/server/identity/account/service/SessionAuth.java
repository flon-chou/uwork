package com.uwork.server.identity.account.service;

import com.uwork.server.identity.account.model.AccountDO;
import com.uwork.server.identity.account.dao.AccountRepository;
import com.uwork.server.identity.account.dao.AuthSessionRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.model.AuthSessionDO;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.Tokens;
import io.jsonwebtoken.Claims;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 登录态鉴权（Bearer access 解析）：验签＋business_auth_session 行 active＋policy_version 一致
 * （软件设计 §5.5.2「逐调用复查」；P-4 sid claim）。失败一律 401 AUTH_INVALID_CREDENTIALS 语义。
 * 实现 common.SessionResolver（包结构整改 T2 倒置）：其余上下文只依赖接口。
 */
@Service
public class SessionAuth implements SessionResolver {

    private final Tokens tokens;
    private final AuthSessionRepository sessions;
    private final AccountRepository accounts;
    private final ClockHolder clock;

    public SessionAuth(
            Tokens tokens, AuthSessionRepository sessions, AccountRepository accounts, ClockHolder clock) {
        this.tokens = tokens;
        this.sessions = sessions;
        this.accounts = accounts;
        this.clock = clock;
    }

    @Override
    public SessionPrincipal resolve(String authorizationHeader) {
        if (authorizationHeader == null || !authorizationHeader.startsWith("Bearer ")) {
            throw unauthorized("缺少 Bearer 访问令牌");
        }
        Claims claims;
        try {
            claims = tokens.parse(authorizationHeader.substring("Bearer ".length()));
        } catch (Exception e) {
            throw unauthorized("访问令牌无效或已过期");
        }
        String accountId = claims.getSubject();
        String sessionId = claims.get(Tokens.CLAIM_SESSION_ID, String.class);
        Integer policyVersion = claims.get(Tokens.CLAIM_POLICY_VERSION, Integer.class);
        if (accountId == null || sessionId == null || policyVersion == null) {
            throw unauthorized("访问令牌缺必要声明");
        }
        AuthSessionDO row =
                sessions.findById(sessionId).orElseThrow(() -> unauthorized("登录会话不存在"));
        if (row.revokedAt() != null
                || !row.expiresAt().toInstant().isAfter(clock.now())
                || !row.accountId().equals(accountId)) {
            throw unauthorized("登录会话已失效");
        }
        // policy_version 以账号实时值为准（改密/策略升级即时失效旧 access；会话行存签发时快照）
        int currentPolicyVersion = accounts
                .findById(accountId)
                .map(AccountDO::policyVersion)
                .orElseThrow(() -> unauthorized("账号不存在"));
        if (currentPolicyVersion != policyVersion) {
            throw unauthorized("访问令牌策略版本已过期，请刷新");
        }
        // 会话域随稳定会话行带出（管理端访问权由拦截器按域校验，§7.10）；本层不设域限制——公共端点行为不变
        return new SessionPrincipal(accountId, sessionId, row.channel(), row.deviceId(), policyVersion);
    }

    private static ApiException unauthorized(String detail) {
        return new ApiException(ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED, detail);
    }
}
