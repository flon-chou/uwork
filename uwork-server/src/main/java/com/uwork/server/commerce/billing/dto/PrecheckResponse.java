package com.uwork.server.commerce.billing.dto;

import java.time.Instant;

/** 预检登记响应（§5.6：返回快照而非新票据，不恢复旧准入票据/收据体系）。 */
public record PrecheckResponse(
        String reply_id,
        String status,
        int rules_version,
        int rate_version,
        String rules_snapshot,
        String pricing_snapshot,
        Instant expires_at) {}
