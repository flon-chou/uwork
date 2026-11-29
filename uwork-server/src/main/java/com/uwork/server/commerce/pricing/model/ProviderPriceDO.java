package com.uwork.server.commerce.pricing.model;

import com.uwork.server.commerce.pricing.model.PriceBandDO;
import com.uwork.server.commerce.pricing.model.PriceDO;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 ProviderPriceDO）。 */
public record ProviderPriceDO(

            String id,
            String provider,
            String modelId,
            String currency,
            java.math.BigDecimal inputPerMtok,
            java.math.BigDecimal outputPerMtok,
            java.math.BigDecimal cacheReadPerMtok,
            java.math.BigDecimal cacheWritePerMtok,
            Instant effectiveFrom,
            Instant effectiveTo) {}
