package com.uwork.server.identity.device.model;

import java.sql.Timestamp;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 com.uwork.server.identity.device.dao.TokenRow）。 */
public record GatewayTokenDO(

            String id,
            String deviceId,
            String tokenHash,
            String status,
            Timestamp revokedAt,
            Timestamp createdAt) {}
