package com.uwork.server.catalog.model;

import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 CapabilityDO）。 */
public record CapabilityDO(

            String capabilityId,
            String kind,
            String publisher,
            String displayName,
            String summary,
            String status,
            Timestamp createdAt) {}
