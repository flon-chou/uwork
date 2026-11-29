package com.uwork.server.commerce.billing.model;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 CreditLotDO）。 */
public record CreditLotDO(

            String id,
            String ownerType,
            String ownerId,
            String source,
            BigDecimal amount,
            BigDecimal remaining,
            String status,
            Instant expiresAt,
            Instant createdAt) {}
