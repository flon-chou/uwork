package com.uwork.server.modelgateway.channel.model;

import java.sql.Timestamp;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 ChannelDO）。 */
public record ChannelDO(

            String id,
            String name,
            String provider,
            String customBaseUrl,
            String customProtocol,
            byte[] apiKeyCipher,
            String modelCatalogJson,
            String status,
            Timestamp lastProbeAt,
            Boolean lastProbeOk,
            Integer lastProbeHttpStatus,
            Integer lastProbeLatencyMs,
            Timestamp updatedAt) {}
