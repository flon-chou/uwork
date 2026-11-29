package com.uwork.server.identity.account.service;

import com.uwork.server.identity.account.model.AccountDO;
import com.uwork.server.identity.account.dao.AccountRepository;
import com.uwork.server.identity.account.dao.AuthSessionRepository;
import com.uwork.server.identity.account.dao.RefreshTokenRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.model.AuthSessionDO;
import com.uwork.server.identity.account.model.RefreshTokenDO;
import com.uwork.server.identity.account.dto.AuthSessionResponse;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import com.uwork.server.common.Tokens;
import java.time.Instant;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 轮换核心事务（T02；独立 bean 使 @Transactional 经代理生效）。
 *
 * <p>锁序：账号→稳定会话→refresh 历史（§3.1 整改计划）。失效判定失败时抛
 * {@link StaleSessionException} 令本事务回滚（含已取行锁）；撤销由编排层
 * （{@link SessionService#rotate}）在锁释放后以独立事务执行，保证
 * 「提交撤销后再返回 401、不随异常回滚」。
 */
@Service
public class SessionRotationCore {

    private final AuthSessionRepository sessions;
    private final RefreshTokenRepository refreshTokens;
    private final AccountRepository accounts;
    private final Tokens tokens;
    private final ClockHolder clock;

    public SessionRotationCore(
            AuthSessionRepository sessions,
            RefreshTokenRepository refreshTokens,
            AccountRepository accounts,
            Tokens tokens,
            ClockHolder clock) {
        this.sessions = sessions;
        this.refreshTokens = refreshTokens;
        this.accounts = accounts;
        this.tokens = tokens;
        this.clock = clock;
    }

    /** 失效会话信号：撤销需求（会话 id）随异常传出，供编排层独立事务执行。 */
    static final class StaleSessionException extends RuntimeException {

        final String sessionId;
        final String tokenId;

        StaleSessionException(String sessionId, String tokenId) {
            super("stale session");
            this.sessionId = sessionId;
            this.tokenId = tokenId;
        }
    }

    @Transactional
    public AuthSessionResponse doRotate(RefreshTokenDO token, SessionService issuer) {
        Instant now = clock.now();
        if (token.expiresAt().toInstant().isBefore(now)) {
            throw new StaleSessionException(null, token.id());
        }
        // 锁序：账号→稳定会话→refresh 历史（§3.1）
        String accountId =
                sessions.findById(token.sessionId())
                        .map(AuthSessionDO::accountId)
                        .orElseThrow(() -> new StaleSessionException(token.sessionId(), token.id()));
        AccountDO account =
                accounts.findByIdForUpdate(accountId)
                        .orElseThrow(() -> new StaleSessionException(token.sessionId(), token.id()));
        AuthSessionDO session =
                sessions.findByIdForUpdate(token.sessionId())
                        .orElseThrow(
                                () -> new StaleSessionException(token.sessionId(), token.id()));
        if (session.revokedAt() != null || session.expiresAt().toInstant().isBefore(now)) {
            throw new StaleSessionException(session.id(), token.id());
        }
        if (!"active".equals(account.status())) {
            throw new StaleSessionException(session.id(), token.id());
        }
        // 策略版本不一致（改密/强制下线）：撤销会话后拒绝；正常刷新不更新策略版本
        if (account.policyVersion() != session.policyVersion()) {
            throw new StaleSessionException(session.id(), token.id());
        }
        // 原子消费旧 token；返回 0 即已消费（复用）→ 撤销稳定会话
        if (!refreshTokens.consume(token.id(), now)) {
            throw new StaleSessionException(session.id(), token.id());
        }
        String newRefresh = Tokens.newRefresh();
        refreshTokens.insert(
                ShortId.next(),
                session.id(),
                sessions.hashOf(newRefresh),
                token.id(),
                now.plus(SessionService.REFRESH_TTL));
        sessions.touchExpiry(session.id(), now.plus(SessionService.REFRESH_TTL));
        return issuer.response(
                session.accountId(),
                account.displayName(),
                newRefresh,
                session.policyVersion(),
                session.id());
    }

    static ApiException asUnauthorized(StaleSessionException e) {
        return unauthorized();
    }

    static ApiException unauthorized() {
        return new ApiException(
                ApiError.AUTH_INVALID_CREDENTIALS,
                HttpStatus.UNAUTHORIZED,
                "会话已失效，请重新登录");
    }
}
