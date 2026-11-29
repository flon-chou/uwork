package com.uwork.server.identity.account.model;

import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 AccountDO）。 */
public record AccountDO(

            String id,
            String primaryEmail,
            String passwordHash,
            String displayName,
            int policyVersion,
            String status,
            java.sql.Timestamp lockedUntil) {}
