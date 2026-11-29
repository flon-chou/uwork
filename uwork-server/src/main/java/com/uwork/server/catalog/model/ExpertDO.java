package com.uwork.server.catalog.model;

import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 ExpertDO）。 */
public record ExpertDO(

            String expertId,
            String kind,
            String displayName,
            String iconUrl,
            String summary,
            String publisher,
            String status,
            Timestamp createdAt) {}
