package com.uwork.server.catalog.model;

import com.uwork.server.catalog.model.CapabilityDO;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 com.uwork.server.catalog.dao.VersionRow）。 */
public record CapabilityVersionDO(

            String id,
            String capabilityId,
            String version,
            String archiveSha256,
            String archiveUrl,
            String signature,
            String permissionsJson,
            String manifestJson,
            String status,
            Timestamp publishedAt,
            Timestamp createdAt) {}
