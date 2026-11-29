package com.uwork.server.commerce.billing.dto;

import java.math.BigDecimal;

/** 守卫裁决（§5.5.2-4/§5.6）：实时有效余额/额度、停止位与停止原因。 */
public record GuardVerdict(
        boolean should_stop,
        String stop_reason,
        BigDecimal effective_balance,
        BigDecimal effective_quota) {}
