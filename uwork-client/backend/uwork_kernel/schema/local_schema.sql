PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;

CREATE TABLE business_space (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('normal','default')),
  default_session_id TEXT,               -- D-09：按会话粒度，记录归属会话；normal 为 NULL
  status TEXT NOT NULL CHECK (status IN ('active','archived')),
  folder_limit INTEGER NOT NULL DEFAULT 16,
  cloud_version INTEGER, synced_at TEXT, -- 组织空间为云元数据缓存；个人空间 NULL
  icon TEXT, color TEXT,               -- 展示元数据：图标/色板编号，NULL=缺省
  deleted_at TEXT, purge_after TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK (owner_type <> 'organization' OR cloud_version IS NOT NULL)
);
CREATE UNIQUE INDEX uq_space_name ON business_space (owner_type, owner_id, name) WHERE deleted_at IS NULL;

CREATE TABLE business_space_folder (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES business_space(id),
  path TEXT NOT NULL, real_path TEXT NOT NULL, alias TEXT,
  mode TEXT NOT NULL DEFAULT 'readwrite' CHECK (mode IN ('readwrite','read')),  -- 只读位预留（基线附录裁定）
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  device_id TEXT NOT NULL, added_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_space_folder ON business_space_folder (space_id, device_id, real_path);
CREATE UNIQUE INDEX uq_space_primary ON business_space_folder (space_id, device_id) WHERE is_primary=1;

CREATE TABLE business_space_session (
  session_id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES business_space(id) ON DELETE CASCADE,
  execution_root TEXT NOT NULL,
  archived_at TEXT,                      -- 2026-11-07 设计轮增补（US-CLI-54，用户已确认）：归档软标记；置空即恢复
  device_id TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX ix_space_session_space ON business_space_session (space_id);

CREATE TABLE business_space_member (      -- P2 组织共享空间模型位
  space_id TEXT NOT NULL REFERENCES business_space(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
  memory_scope TEXT NOT NULL CHECK (memory_scope IN ('private','shared')),
  derived_from_membership_version INTEGER NOT NULL,
  PRIMARY KEY (space_id, account_id)
);

CREATE TABLE business_capability_install (
  id TEXT PRIMARY KEY,
  capability_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('skill','connector','plugin')),
  version TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('marketplace','organization','custom','agent_created','plugin_component','migration')),
  origin_ref TEXT,
  scope TEXT NOT NULL CHECK (scope IN ('device','account')),
  status TEXT NOT NULL CHECK (status IN ('installed','broken','uninstalled')), -- 仅物理安装态
  directory TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL CHECK (length(archive_sha256)=64),
  links_json TEXT NOT NULL DEFAULT '[]',
  references_json TEXT NOT NULL DEFAULT '[]', -- 完整引用来源，结构见 §3.9
  conflict TEXT,
  installed_at TEXT NOT NULL, deleted_at TEXT
);
CREATE UNIQUE INDEX uq_capability_active ON business_capability_install (scope, capability_id)
  WHERE status NOT IN ('uninstalled') AND deleted_at IS NULL;

CREATE TABLE business_capability_install_operation (
  id TEXT PRIMARY KEY,
  install_id TEXT NOT NULL REFERENCES business_capability_install(id),
  scope TEXT NOT NULL CHECK (scope IN ('device','account')),
  capability_id TEXT NOT NULL,
  operation_type TEXT NOT NULL CHECK (operation_type IN ('install','update','uninstall')),
  stage TEXT NOT NULL CHECK (stage IN ('downloading','verifying','staging','installing','committed','failed')),
  target_version TEXT NOT NULL, target_archive_sha256 TEXT NOT NULL CHECK (length(target_archive_sha256)=64),
  previous_version TEXT, previous_archive_sha256 TEXT,
  target_path TEXT NOT NULL, staging_path TEXT NOT NULL, backup_path TEXT,
  error TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT
);
CREATE UNIQUE INDEX uq_install_operation_active ON business_capability_install_operation(scope, capability_id)
  WHERE stage NOT IN ('committed','failed');

CREATE TABLE business_expert_install (
  id TEXT PRIMARY KEY,
  expert_id TEXT NOT NULL,
  name TEXT NOT NULL, icon_url TEXT, summary TEXT,
  definition_version INTEGER NOT NULL,
  definition_hash TEXT NOT NULL,
  bindings_json TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  authorization_requirements_json TEXT NOT NULL DEFAULT '[]',
  team_summary_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('installed','enabled','disabled','pending_authorization','broken')),
  installed_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX uq_expert_active ON business_expert_install (expert_id) WHERE deleted_at IS NULL;

CREATE TABLE business_pending_reply (
  reply_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  space_id TEXT,
  started_at TEXT NOT NULL, committed_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','committed','interrupted')),
  billed_msg_ids TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE business_settle_outbox (
  id TEXT PRIMARY KEY,
  reply_id TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','acked','dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE business_audit_outbox (      -- 端侧审计哈希链（MVP 立项，DECISION 裁定）
  id TEXT PRIMARY KEY,
  chain_index INTEGER NOT NULL,           -- 全局递增链位置
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,             -- 元数据级，无正文
  prev_hash TEXT NOT NULL,                -- 前条 entry_hash（创世为 64 个 0）
  entry_hash TEXT NOT NULL,               -- sha256(prev_hash || chain_index || payload)
  created_at TEXT NOT NULL,
  flushed_at TEXT
);
CREATE UNIQUE INDEX uq_audit_outbox_chain ON business_audit_outbox (chain_index);
CREATE INDEX ix_audit_outbox_pending ON business_audit_outbox (id) WHERE flushed_at IS NULL;

CREATE TABLE system_preference_cache (
  account_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,             -- {model:{pref_version,value},capability:{pref_version,enabled_capability_ids}}
  pref_version INTEGER NOT NULL,         -- 本地缓存修订号，不混作两个云端版本
  pending_write_json TEXT NOT NULL DEFAULT '{}', -- 按 model/capability 存待覆盖值与本地写入 ID/时间
  has_unsynced_write INTEGER NOT NULL DEFAULT 0 CHECK (has_unsynced_write IN (0,1)),
  fetched_at TEXT NOT NULL
);

CREATE TABLE business_automation_task_definition (   -- P1
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES business_space(id),
  name TEXT NOT NULL,
  schedule_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  schedule_effective_at TEXT NOT NULL,
  reconciled_through_at TEXT NOT NULL,    -- 当前 revision 已完整处理的应触发区间水位
  next_due_at TEXT,                      -- 官方表达式计算器算出的下一应触发 UTC 时刻
  once_consumed_at TEXT,                 -- once 已产生 pending 或 missed，永不自动重触
  prompt TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  deleted_at TEXT,                       -- 2026-11-07 设计轮增补（US-CLI-65，用户已确认）：墓碑软删，删除任务后历史执行记录保留可查
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE business_automation_task_occurrence (   -- P1
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES business_automation_task_definition(id), -- 墓碑保留历史，不级联删
  definition_revision INTEGER NOT NULL,
  trigger_key TEXT NOT NULL,             -- scheduled:<revision>:<UTC> / missed:<revision>:<from>:<to> / manual:<idempotency_id>
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled','manual','reconciliation')),
  planned_at TEXT NOT NULL,
  covered_from TEXT, covered_through TEXT, missed_count INTEGER NOT NULL DEFAULT 0,
  definition_snapshot_json TEXT NOT NULL, -- 本次 prompt/schedule/space 快照，仅本地
  rerun_of TEXT REFERENCES business_automation_task_occurrence(id),
  session_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','running','done','failed','missed')),
  started_at TEXT, finished_at TEXT,
  report_json TEXT, created_at TEXT NOT NULL,
  UNIQUE (task_id, trigger_key),
  CHECK (missed_count >= 0)
);
CREATE INDEX ix_task_occurrence_queue ON business_automation_task_occurrence(status, planned_at);
CREATE TRIGGER task_occurrence_terminal BEFORE UPDATE OF status ON business_automation_task_occurrence
WHEN OLD.status IN ('done','failed','missed') AND NEW.status <> OLD.status
BEGIN SELECT RAISE(ABORT, 'terminal occurrence'); END;
CREATE TRIGGER task_occurrence_transition BEFORE UPDATE OF status ON business_automation_task_occurrence
WHEN NEW.status <> OLD.status AND NOT (
  (OLD.status='pending' AND NEW.status IN ('running','failed')) OR
  (OLD.status='running' AND NEW.status IN ('done','failed')))
BEGIN SELECT RAISE(ABORT, 'invalid occurrence transition'); END;

CREATE TABLE business_custom_model (        -- 自定义模型（BYOK）本地登记；密钥不入表，只在内核内存
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  provider TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('openai','anthropic')),
  base_url TEXT NOT NULL,
  upstream_model TEXT NOT NULL,
  context_size INTEGER NOT NULL CHECK (context_size >= 1024),
  supports_thinking INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  credential_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
