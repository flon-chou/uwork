package com.uwork.server.common;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class TraceIdsTest {

    @Test
    void traceIdOnlyAcceptsRegisteredShape() {
        assertThat(TraceIds.isValid("tra2bcdefghj")).isTrue();
        assertThat(TraceIds.isValid("bad")).isFalse();
        assertThat(TraceIds.isValid(null)).isFalse();
        assertThat(TraceIds.generate()).matches("tr[a-z2-7]{10}");
    }
}
