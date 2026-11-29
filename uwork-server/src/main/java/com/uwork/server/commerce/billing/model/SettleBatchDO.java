package com.uwork.server.commerce.billing.model;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 SettleBatchDO）。 */
public record SettleBatchDO(

            String replyId,
            String accountId,
            String deviceId,
            String authSessionId,
            String spaceId,
            String ownerType,
            String ownerId,
            Integer membershipVersion,
            String quotaPeriod,
            String status,
            String stopReason,
            int rateVersion,
            int rulesVersion,
            String rulesSnapshot,
            String pricingSnapshot,
            BigDecimal accruedCredits,
            BigDecimal settledCredits,
            BigDecimal platformCoveredCredits,
            String finishedReason,
            Instant openedAt,
            Instant expiresAt,
            Instant settledAt) {}
