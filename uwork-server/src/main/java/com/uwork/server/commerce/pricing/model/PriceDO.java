package com.uwork.server.commerce.pricing.model;

import com.uwork.server.commerce.pricing.model.PriceBandDO;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 PriceDO）。 */
public record PriceDO(

            String id,
            String modelId,
            String provider,
            boolean cacheInPromptTokens,
            int rateVersion,
            BigDecimal inputPerKtok,
            BigDecimal outputPerKtok,
            BigDecimal cacheReadPerKtok,
            BigDecimal cacheWritePerKtok,
            BigDecimal minChargeCredits,
            Instant effectiveFrom,
            Instant effectiveTo) {}
