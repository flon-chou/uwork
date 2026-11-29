package com.uwork.server.catalog.model;

import com.uwork.server.catalog.model.ExpertDO;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 com.uwork.server.catalog.dao.VersionRow）。 */
public record ExpertVersionDO(

            String id,
            String expertId,
            int definitionVersion,
            String definitionHash,
            String bindingsJson,
            String permissionsJson,
            String authorizationRequirementsJson,
            String teamConfigJson,
            String persona,
            String status,
            Timestamp publishedAt,
            Timestamp createdAt) {}
