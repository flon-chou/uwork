package com.uwork.server.common;

import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.Tokens;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.ExpiredJwtException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Base64;
import org.junit.jupiter.api.Test;

class TokensTest {

    private static final byte[] SECRET = new byte[32];

    static {
        new java.security.SecureRandom().nextBytes(SECRET);
    }

    @Test
    void accessRoundTripCarriesClaims() {
        Tokens tokens = tokensAt(Instant.parse("2026-11-19T00:00:00Z"));
        String jwt = tokens.issueAccess("qz4m2xk7ab3c", 7, "ses000000001");
        Claims claims = tokens.parse(jwt);
        assertEquals("qz4m2xk7ab3c", claims.getSubject());
        assertEquals(7, claims.get(Tokens.CLAIM_POLICY_VERSION, Integer.class));
        assertEquals("ses000000001", claims.get(Tokens.CLAIM_SESSION_ID, String.class));
        assertEquals(Tokens.AUDIENCE, claims.getAudience().toArray()[0]);
    }

    @Test
    void expiredAccessFailsToParse() {
        Tokens issued = tokensAt(Instant.parse("2026-11-19T00:00:00Z"));
        Tokens later = tokensAt(
                Instant.parse("2026-11-19T00:00:00Z").plus(Tokens.ACCESS_TTL).plusSeconds(1));
        String jwt = issued.issueAccess("qz4m2xk7ab3c", 1, "ses000000001");
        assertThrows(ExpiredJwtException.class, () -> later.parse(jwt));
    }

    @Test
    void accessExpiresInFifteenMinutes() {
        Tokens tokens = tokensAt(Instant.parse("2026-11-19T00:00:00Z"));
        Claims claims = tokens.parse(tokens.issueAccess("qz4m2xk7ab3c", 1, "ses000000002"));
        Duration ttl = Duration.between(
                claims.getIssuedAt().toInstant(), claims.getExpiration().toInstant());
        assertEquals(Duration.ofMinutes(15), ttl);
    }

    @Test
    void refreshIsFortyFourCharBase64() {
        String refresh = Tokens.newRefresh();
        assertEquals(44, refresh.length(), "256bit → base64 44 字符（含填充）");
        assertEquals(32, Base64.getDecoder().decode(refresh).length);
        assertTrue(Tokens.newRefresh().matches("[A-Za-z0-9+/]{43}="));
    }

    private Tokens tokensAt(Instant instant) {
        return new Tokens(
                SECRET,
                new ClockHolder(Clock.fixed(instant, ZoneOffset.UTC)));
    }
}
