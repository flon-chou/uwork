-- V12 能力来源字段与幂等请求表（软件设计 §2.7.1 目标镜像、§3.17 契约）。
-- business_capability 增能力级来源六列与来源/名称唯一键；新增 business_capability_import_request 幂等请求表。
-- 手工创建能力写 source_type='manual'、其余来源列为空；(source_type,source_external_id) 唯一，
-- (kind,publisher,display_name) 唯一（重复导入拒绝覆盖）。

ALTER TABLE business_capability
  ADD COLUMN source_type VARCHAR(16) NOT NULL DEFAULT 'manual'
    CHECK (source_type IN ('manual','skillhub','modelscope','mcp','openapi')),
  ADD COLUMN source_external_id VARCHAR(255) NULL,
  ADD COLUMN source_url VARCHAR(1024) NULL,
  ADD COLUMN source_license VARCHAR(128) NULL,
  ADD COLUMN upstream_version VARCHAR(64) NULL,
  ADD COLUMN last_synced_at TIMESTAMP(6) NULL,
  ADD UNIQUE KEY uq_capability_source (source_type, source_external_id),
  ADD UNIQUE KEY uq_capability_name (kind, publisher, display_name);

CREATE TABLE business_capability_import_request (
  actor_account_id VARCHAR(12) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  source_type VARCHAR(16) NOT NULL
    CHECK (source_type IN ('manual','skillhub','modelscope','mcp','openapi')),
  request_hash CHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('processing','succeeded','partial','failed')),
  result_json JSON NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  completed_at TIMESTAMP(6) NULL,
  PRIMARY KEY (actor_account_id, idempotency_key),
  INDEX ix_capability_import_actor (actor_account_id, created_at)
) ENGINE=InnoDB;
