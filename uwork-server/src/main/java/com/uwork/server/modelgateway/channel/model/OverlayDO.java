package com.uwork.server.modelgateway.channel.model;

import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 OverlayDO）。 */
public record OverlayDO(

            String modelId,
            boolean isAvailable,
            String defaultLevel,
            String displayName,
            Timestamp updatedAt) {}
