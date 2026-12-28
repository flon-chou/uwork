package com.uwork.server.catalog.model;

import java.sql.Timestamp;

/**
 * business 表行领域模型（包结构整改 T4：原 CapabilityDO）。
 * 来源字段（V12）：能力级来源真源；手工创建 source_type='manual' 且其余来源列为空。
 * 图标字段（V15）：能力级展示键 icon_key（只命中本地图标注册表；展示解析优先本列，
 * 回退版本 capability_json.icon_key）。
 * 名称与覆盖（V38）：name 为入口清单声明名（随制品写入刷新，缺失回退 display_name），
 * summary_override 为运营覆盖描述（NULL＝无覆盖，优先于派生 summary）。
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
        String iconKey,
        String name,
        String summaryOverride) {

    /** 既有构造（V38 前的建行点沿用）：name 回退 display_name、summary_override 缺省 null。 */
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
            Timestamp createdAt,
            String iconKey) {
        this(capabilityId, kind, publisher, displayName, summary, status, sourceType,
                sourceExternalId, sourceUrl, sourceLicense, upstreamVersion, lastSyncedAt,
                createdAt, iconKey, displayName, null);
    }

    /** 既有构造（V15 前的建行点沿用）：icon_key、name 回退 display_name 且无覆盖。 */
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
                createdAt, null, displayName, null);
    }

    /** 对外有效描述（V38）：运营覆盖优先于派生的 summary。 */
    public String effectiveSummary() {
        return summaryOverride() != null ? summaryOverride() : summary();
    }
}