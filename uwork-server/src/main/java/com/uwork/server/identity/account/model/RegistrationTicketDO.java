package com.uwork.server.identity.account.model;

import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** business 表行领域模型（包结构整改 T4：原 RegistrationTicketDO）。 */
public record RegistrationTicketDO(

            String id,
            String tokenHash,
            String channel,
            String target,
            String payload,
            int attemptCount,
            Timestamp expiresAt,
            Timestamp consumedAt) {}
