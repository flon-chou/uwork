package com.uwork.server.auth;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.auth.AuthSessionRepository.SessionRow;
import com.uwork.server.auth.dto.AuthSessionResponse;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import com.uwork.server.shared.Tokens;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 会话签发与 refresh 轮换/复用检测（软件设计 §7.5「会话」行：30 天滚动轮换，复用即吊销该链）。 */
@Service
public class SessionService {

    public static final Duration REFRESH_TTL = Duration.ofDays(30);

    private final AuthSessionRepository sessions;
    private final AccountRepository accounts;
    private final Tokens tokens;
    private final ClockHolder clock;

    public SessionService(
            AuthSessionRepository sessions, AccountRepository accounts, Tokens tokens, ClockHolder clock) {
        this.sessions = sessions;
        this.accounts = accounts;
        this.tokens = tokens;
        this.clock = clock;
    }

    public AuthSessionResponse issue(String accountId, int policyVersion) {
        Instant now = clock.now();
        String refresh = Tokens.newRefresh();
        String sessionId = ShortId.next();
        sessions.insert(
                sessionId,
                accountId,
                ShortId.next(),
                null,
                sessions.hashOf(refresh),
                policyVersion,
                now.plus(REFRESH_TTL));
        return response(accountId, refresh, policyVersion, sessionId);
    }

    /** 轮换：旧行吊销＋新行（同 family）签发；命中已吊销行视为复用，吊销整链。 */
    public AuthSessionResponse rotate(String refreshToken) {
        Instant now = clock.now();
        String hash = sessions.hashOf(refreshToken);
        Optional<SessionRow> found = sessions.findByRefreshHash(hash);
        SessionRow row =
                found.orElseThrow(
                        () ->
                                new ApiException(
                                        ApiError.AUTH_INVALID_CREDENTIALS,
                                        HttpStatus.UNAUTHORIZED,
                                        "会话已失效，请重新登录"));
        if (row.revokedAt() != null || row.expiresAt().toInstant().isBefore(now)) {
            sessions.revokeFamily(row.familyId(), now);
            throw new ApiException(
                    ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED, "会话已失效，请重新登录");
        }
        sessions.revoke(row.id(), now);
        AccountRepository.AccountRow account =
                accounts
                        .findById(row.accountId())
                        .orElseThrow(
                                () ->
                                        new ApiException(
                                                ApiError.AUTH_INVALID_CREDENTIALS,
                                                HttpStatus.UNAUTHORIZED,
                                                "会话已失效，请重新登录"));
        String newRefresh = Tokens.newRefresh();
        String newSessionId = ShortId.next();
        sessions.insert(
                newSessionId,
                row.accountId(),
                row.familyId(),
                row.id(),
                sessions.hashOf(newRefresh),
                account.policyVersion(),
                now.plus(REFRESH_TTL));
        return response(row.accountId(), newRefresh, account.policyVersion(), newSessionId);
    }

    /** 响应体构造（expires_in=access 有效期秒数；access 携 sid claim——P-4）。 */
    public AuthSessionResponse response(String accountId, String refresh, int policyVersion, String sessionId) {
        String access = tokens.issueAccess(accountId, policyVersion, sessionId);
        return new AuthSessionResponse(
                accountId, access, refresh, Tokens.ACCESS_TTL.toSeconds());
    }
}
