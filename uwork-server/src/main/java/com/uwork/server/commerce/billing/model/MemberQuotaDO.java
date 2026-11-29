package com.uwork.server.commerce.billing.model;

import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 MemberQuotaDO）。 */
public record MemberQuotaDO(

            String id, String organizationId, String accountId, String period,
            BigDecimal quotaCredits, BigDecimal usedCredits) {}
