package com.uwork.server.commerce.plan.model;

import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 PlanDO）。 */
public record PlanDO(

            String id,
            String code,
            String name,
            String audience,
            String status,
            BigDecimal price,
            String currency,
            String billingCycle,
            BigDecimal creditsIncluded,
            String creditsSource,
            BigDecimal bonusCredits,
            Integer validityDays,
            Integer seatCount,
            int configVersion,
            Timestamp createdAt,
            Timestamp updatedAt) {}
