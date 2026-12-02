package com.uwork.server.catalog.model;

import java.sql.Timestamp;

/**
 * business 表行领域模型（包结构整改 T4：原 CapabilityDO）。
 * 来源字段（V12）：能力级来源真源；手工创建 source_type='manual' 且其余来源列为空。
 * 图标字段（V15）：能力级展示键 icon_key（只命中本地图标注册表；展示解析优先本列，
 * 回退版本 capability_json.icon_key）。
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
        Timestamp createdAt,
        String iconKey) {

    /** 既有构造（V15 前的建行点沿用）：icon_key 缺省 null。 */
    public CapabilityDO(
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
            Timestamp createdAt) {
        this(capabilityId, kind, publisher, displayName, summary, status, sourceType,
                sourceExternalId, sourceUrl, sourceLicense, upstreamVersion, lastSyncedAt,
                createdAt, null);
    }
}