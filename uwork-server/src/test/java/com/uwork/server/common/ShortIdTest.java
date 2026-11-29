package com.uwork.server.common;

import com.uwork.server.common.ShortId;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.HashSet;
import org.junit.jupiter.api.Test;

class ShortIdTest {

    @Test
    void generatedIdsMatchShortIdPattern() {
        for (int i = 0; i < 10_000; i++) {
            assertTrue(ShortId.isValid(ShortId.next()), "须匹配 ^[a-z2-7]{12}$");
        }
    }

    @Test
    void generatedIdsAreUniqueWithinTenThousand() {
        HashSet<String> seen = new HashSet<>();
        for (int i = 0; i < 10_000; i++) {
            seen.add(ShortId.next());
        }
        assertEquals(10_000, seen.size());
    }

    @Test
    void rejectsNullAndMalformed() {
        assertFalse(ShortId.isValid(null));
        assertFalse(ShortId.isValid(""));
        assertFalse(ShortId.isValid("018945abcdef"));
        assertFalse(ShortId.isValid("qz4m2xk7ab3"));
    }
}
