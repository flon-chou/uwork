package com.uwork.server.identity.account.service;

import com.uwork.server.identity.account.dao.AuthSessionRepository;
import com.uwork.server.identity.account.dao.RefreshTokenRepository;
import com.uwork.server.identity.account.dto.AuthSessionResponse;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.common.ShortId;
import com.uwork.server.common.Tokens;
import java.time.Instant;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 会话签发、轮换编排与登出（稳定会话模型，T02；§3.1 整改计划；软件设计 §7.5）。
 *
 * <p>稳定会话（business_auth_session）为一次登录生命周期的标识，正常刷新不撤销会话、
 * 不使在途轮失效；轮换历史在 business_auth_refresh_token（token_hash 唯一，原子消费）。
 * 轮换核心事务在 {@link SessionRotationCore}；失效/复用的会话撤销在核心事务回滚、
 * 行锁释放后以独立事务执行，再返回 401——撤销不随异常回滚。
 *
 * <p>会话域（软件设计 §7.10）：签发时随入口定域——公共登录方式固定
 * {@link SessionPrincipal#CHANNEL_USER}，运营登录端点 {@link SessionPrincipal#CHANNEL_ADMIN}；
 * 轮换沿稳定会话行续签，域不漂移。会话域常量定义在 {@link SessionPrincipal}（common）。
 */
@Service
public class SessionService {

    public static final java.time.Duration REFRESH_TTL = java.time.Duration.ofDays(30);

    private final AuthSessionRepository sessions;
    private final RefreshTokenRepository refreshTokens;
    private final SessionRotationCore rotationCore;
    private final Tokens tokens;
    private final ClockHolder clock;

    public SessionService(
            AuthSessionRepository sessions,
            RefreshTokenRepository refreshTokens,
            SessionRotationCore rotationCore,
            Tokens tokens,
            ClockHolder clock) {
        this.sessions = sessions;
        this.refreshTokens = refreshTokens;
        this.rotationCore = rotationCore;
        this.tokens = tokens;
        this.clock = clock;
    }

    /** 签发稳定会话（会话域随入口传入：{@link SessionPrincipal#CHANNEL_USER}／{@link SessionPrincipal#CHANNEL_ADMIN}）。 */
    @Transactional
    public AuthSessionResponse issue(
            String accountId, String displayName, int policyVersion, String channel) {
        Instant now = clock.now();
        String sessionId = ShortId.next();
        sessions.insert(sessionId, accountId, channel, policyVersion, now.plus(REFRESH_TTL));
        String refresh = Tokens.newRefresh();
        refreshTokens.insert(
                ShortId.next(), sessionId, sessions.hashOf(refresh), null, now.plus(REFRESH_TTL));
        return response(accountId, displayName, refresh, policyVersion, sessionId);
    }

    /**
     * 轮换编排：核心事务失败（会话失效/账号禁用/策略升级/复用）时先以独立事务
     * 撤销稳定会话并消费 token（幂等），提交后再返回 401（§3.1）。
     */
    public AuthSessionResponse rotate(String refreshToken) {
        String hash = sessions.hashOf(refreshToken);
        var token =
                refreshTokens
                        .findByTokenHash(hash)
                        .orElseThrow(SessionRotationCore::unauthorized);
        try {
            return rotationCore.doRotate(token, this);
        } catch (SessionRotationCore.StaleSessionException e) {
            Instant now = clock.now();
            if (e.sessionId != null) {
                sessions.revokeIndependent(e.sessionId, now);
            }
            if (e.tokenId != null) {
                refreshTokens.consume(e.tokenId, now);
            }
            throw SessionRotationCore.asUnauthorized(e);
        }
    }

    /** 登出（§7.8 T01 登记）：仅撤销当前 Bearer 对应稳定会话。 */
    @Transactional
    public void logout(String sessionId) {
        sessions.revoke(sessionId, clock.now());
    }

    /** 响应体构造（expires_in=access 有效期秒数；access 携 sid claim——P-4）。 */
    public AuthSessionResponse response(
            String accountId, String displayName, String refresh, int policyVersion, String sessionId) {
        String access = tokens.issueAccess(accountId, policyVersion, sessionId);
        return new AuthSessionResponse(
                accountId, displayName, access, refresh, Tokens.ACCESS_TTL.toSeconds());
    }
}
