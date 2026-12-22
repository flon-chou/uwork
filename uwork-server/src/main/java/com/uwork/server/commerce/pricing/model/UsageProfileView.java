package com.uwork.server.commerce.pricing.model;

import java.time.Instant;

/** 平台用量画像版本行视图（system_usage_profile 最新行：权重与版本元信息；updated_at 取 created_at 列）。 */
public record UsageProfileView(
        UsageProfile profile,
        int version,
        String updatedBy,
        Instant createdAt) {}
