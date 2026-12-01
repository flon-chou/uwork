package com.uwork.server.catalog.model;

import java.sql.Timestamp;

/** business_capability_import_request 行领域模型：幂等请求状态机（processing→succeeded/partial/failed）。 */
public record CapabilityImportRequestDO(
        String actorAccountId,
        String idempotencyKey,
        String sourceType,
        String requestHash,
        String status,
        String resultJson,
        Timestamp createdAt,
        Timestamp completedAt) {}
