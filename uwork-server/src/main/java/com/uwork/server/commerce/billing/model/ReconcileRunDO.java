package com.uwork.server.commerce.billing.model;

import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 ReconcileRunDO）。 */
public record ReconcileRunDO(

            String id,
            String jobKind,
            String periodKey,
            String status,
            String leaseOwner,
            Instant leaseExpiresAt,
            String resultMeta,
            Instant startedAt,
            Instant finishedAt) {}
