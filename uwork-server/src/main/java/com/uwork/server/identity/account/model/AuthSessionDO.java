package com.uwork.server.identity.account.model;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** business 表行领域模型（包结构整改 T4：原 AuthSessionDO）。 */
public record AuthSessionDO(

            String id, String accountId, String channel, String deviceId, int policyVersion,
            Timestamp expiresAt, Timestamp revokedAt) {}
