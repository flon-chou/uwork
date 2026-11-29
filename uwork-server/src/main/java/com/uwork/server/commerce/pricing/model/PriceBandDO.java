package com.uwork.server.commerce.pricing.model;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 PriceBandDO）。 */
public record PriceBandDO(

            String id,
            String modelId,
            LocalTime bandStart,
            LocalTime bandEnd,
            List<Integer> weekdays,
            String pricingMode,
            BigDecimal multiplier,
            BigDecimal inputPerKtok,
            BigDecimal outputPerKtok,
            BigDecimal cacheReadPerKtok,
            BigDecimal cacheWritePerKtok,
            int rateVersion,
            Instant effectiveFrom,
            Instant effectiveTo,
            String status) {}
