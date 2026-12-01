package com.uwork.server.catalog.model;

import java.sql.Timestamp;

/**
 * business 表行领域模型（包结构整改 T4：原 CapabilityDO）。
 * 来源字段（V12）：能力级来源真源；手工创建 source_type='manual' 且其余来源列为空。
 */
public record CapabilityDO(
        String capabilityId,
        String kind,
        String publisher,
        String displayName,
        String summary,
        String status,
        String sourceType,
        String sourceExternalId,
        String sourceUrl,
        String sourceLicense,
        String upstreamVersion,
        Timestamp lastSyncedAt,
        Timestamp createdAt) {}
