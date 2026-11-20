package com.uwork.server.shared;

import java.time.Clock;
import java.time.Instant;

/** 系统时钟单点（测试注入固定时钟用）。 */
public final class ClockHolder {

    private final Clock clock;

    public ClockHolder(Clock clock) {
        this.clock = clock;
    }

    public static ClockHolder system() {
        return new ClockHolder(Clock.systemUTC());
    }

    public Instant now() {
        return clock.instant();
    }

    public Clock clock() {
        return clock;
    }
}
