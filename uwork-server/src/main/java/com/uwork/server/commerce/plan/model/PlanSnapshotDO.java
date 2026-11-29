package com.uwork.server.commerce.plan.model;

import com.uwork.server.commerce.plan.model.PlanDO;
import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 PlanSnapshotDO）。 */
public record PlanSnapshotDO(

            String id,
            String planId,
            String code,
            int configVersion,
            String name,
            String audience,
            BigDecimal price,
            String currency,
            String billingCycle,
            BigDecimal creditsIncluded,
            BigDecimal bonusCredits,
            Integer validityDays,
            Integer seatCount,
            Timestamp createdAt) {}
