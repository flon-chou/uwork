package com.uwork.server.auth;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.auth.dto.AuthSessionResponse;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import com.uwork.server.shared.Tokens;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/** 会话签发与 refresh 轮换（软件设计 §7.5「会话」行；DDL=business_auth_session）。 */
@Service
public class SessionService {

    public static final Duration REFRESH_TTL = Duration.ofDays(30);

    private final JdbcTemplate jdbc;
    private final Tokens tokens;
    private final ClockHolder clock;

    public SessionService(JdbcTemplate jdbc, Tokens tokens, ClockHolder clock) {
        this.jdbc = jdbc;
        this.tokens = tokens;
        this.clock = clock;
    }

    public AuthSessionResponse issue(String accountId, int policyVersion) {
        String refresh = Tokens.newRefresh();
        String sessionId = ShortId.next();
        String familyId = ShortId.next();
        Instant now = clock.now();
        jdbc.update(
                "INSERT INTO business_auth_session (id, account_id, device_id, family_id,"
                        + " refresh_token_hash, policy_version, expires_at)"
                        + " VALUES (?, ?, NULL, ?, ?, ?, ?)",
                sessionId,
                accountId,
                familyId,
                DigestUtil.sha256Hex(refresh),
                policyVersion,
                Timestamp.from(now.plus(REFRESH_TTL)));
        String access = tokens.issueAccess(accountId, policyVersion);
        return new AuthSessionResponse(accountId, access, refresh, Tokens.ACCESS_TTL.toSeconds());
    }
}
