package com.uwork.server.identity.account.model;

import com.uwork.server.identity.account.service.SessionService;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 RefreshTokenDO）。 */
public record RefreshTokenDO(

            String id,
            String sessionId,
            String tokenHash,
            String parentId,
            Timestamp consumedAt,
            Timestamp expiresAt) {}
