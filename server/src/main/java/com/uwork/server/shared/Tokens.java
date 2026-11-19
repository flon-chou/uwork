package com.uwork.server.shared;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Date;
import javax.crypto.SecretKey;

/** 访问令牌（JWT HMAC-SHA256，15 分钟）与刷新令牌（不透明 256bit 随机串）签发/解析（软件设计 §7.5）。 */
public final class Tokens {

    public static final Duration ACCESS_TTL = Duration.ofMinutes(15);
    public static final String AUDIENCE = "uwork.api";
    public static final String CLAIM_POLICY_VERSION = "pv";
    public static final String CLAIM_SESSION_ID = "sid"; // P-4：调用记录 auth_session_id 非空与逐调用会话复查

    private static final SecureRandom RANDOM = new SecureRandom();

    private final SecretKey key;
    private final ClockHolder clock;

    public Tokens(byte[] hmacSecret, ClockHolder clock) {
        this.key = Keys.hmacShaKeyFor(hmacSecret);
        this.clock = clock;
    }

    public String issueAccess(String accountId, int policyVersion, String sessionId) {
        Instant now = clock.now();
        return Jwts.builder()
                .subject(accountId)
                .audience()
                .add(AUDIENCE)
                .and()
                .claim(CLAIM_POLICY_VERSION, policyVersion)
                .claim(CLAIM_SESSION_ID, sessionId)
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plus(ACCESS_TTL)))
                .signWith(key, Jwts.SIG.HS256)
                .compact();
    }

    public Claims parse(String jwt) {
        io.jsonwebtoken.Clock parserClock = () -> Date.from(clock.now());
        return Jwts.parser()
                .verifyWith(key)
                .clock(parserClock)
                .build()
                .parseSignedClaims(jwt)
                .getPayload();
    }

    public static String newRefresh() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Base64.getEncoder().encodeToString(bytes);
    }
}
