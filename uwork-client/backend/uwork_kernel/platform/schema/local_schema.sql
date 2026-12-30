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
  workspace_id TEXT NOT NULL,             -- 官方工作区实例身份（SessionConfig.workspace_id）；执行根按实例解析，团队内子 Agent 继承 Leader 的实例（§8.3）
  space_id TEXT NOT NULL REFERENCES business_space(id) ON DELETE CASCADE,
  execution_root TEXT NOT NULL,
  archived_at TEXT,                      -- 2026-11-07 设计轮增补（US-CLI-54，用户已确认）：归档软标记；置空即恢复
  device_id TEXT NOT NULL, created_at TEXT NOT NULL,
  title_source TEXT NOT NULL DEFAULT 'temp'
    CHECK (title_source IN ('temp','auto','manual'))  -- 2026-12 会话运行时整改：temp=官方名仍占位（naming.auto=True，显示临时标题投影），auto=官方命名已落地，manual=用户手动改名
);
CREATE INDEX ix_space_session_space ON business_space_session (space_id);
CREATE UNIQUE INDEX uq_space_session_workspace ON business_space_session (workspace_id);

CREATE TABLE business_space_kb (          -- 空间↔知识库多对多绑定（§8.12／§8.19.2 保留件 8，2026-12-25）
  space_id TEXT NOT NULL REFERENCES business_space(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL,                    -- 官方知识库记录标识（engine.db，跨库不建外键）
  added_at TEXT NOT NULL,
  PRIMARY KEY (space_id, kb_id)
);
CREATE INDEX ix_space_kb_kb ON business_space_kb (kb_id);

CREATE TABLE business_kb_doc_summary (    -- 知识库文档摘要（§8.19.2 保留件 7，2026-12-25）
  kb_id TEXT NOT NULL,                    -- 官方知识库记录标识（engine.db，跨库不建外键）
  doc_id TEXT NOT NULL,                   -- 官方文档记录标识；文档重试后标识变更，旧行随旧文档删除
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (kb_id, doc_id)
);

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
  origin TEXT NOT NULL CHECK (origin IN ('marketplace','organization','custom','plugin_component')),
  origin_ref TEXT,
  scope TEXT NOT NULL CHECK (scope IN ('device','account')),
  status TEXT NOT NULL CHECK (status IN ('installed','broken','uninstalled')), -- 仅物理安装态
  directory TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL CHECK (length(archive_sha256)=64),
  references_json TEXT NOT NULL DEFAULT '[]', -- 完整引用来源：项 {kind:plugin|expert|direct, ref_id, account_id, compat_range}（§3.9）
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

-- >>> 聊天执行域（2026-11-29 聊天窗口重设计登记；整段 DDL 唯一登记为软件设计 §2.7.2，
-- >>> 聊天执行域（唯一 schema 真源；不保留历史迁移段或旧字段兼容读取）
CREATE TABLE business_chat_dispatch (     -- 发送/编辑重发幂等与草稿建会话进度（2026-11-29 聊天窗口重设计登记，§8.14）
  client_message_id TEXT PRIMARY KEY,     -- 发送幂等键（术语表 A.2.4）：renderer 生成、main 校验、内核持久化；不是轮 ID
  account_id TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('draft','session')),
  owner_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_digest TEXT NOT NULL,           -- send 绑 owner+operation+payload；edit_resend 绑 session+operation+target/target_created_at/anchor+payload
  operation TEXT NOT NULL DEFAULT 'send' CHECK (operation IN ('send','edit_resend')),
  target_message_id TEXT,                 -- 仅 edit_resend：截断目标用户消息 ID
  target_created_at TEXT,                 -- 仅 edit_resend：目标已删除后按 (target_created_at,target_message_id) 恢复定位
  anchor_message_id TEXT,                 -- 仅 edit_resend：目标之前最后一条消息 ID，目标为首条时为空
  status TEXT NOT NULL CHECK (status IN ('prepared','dispatching','accepted','unknown','failed')),
  session_id TEXT,                        -- 草稿建会话进度：官方 session_id（创建后立即持久化）
  agent_id TEXT,
  bind_status INTEGER,                    -- 草稿绑定结果（§8.6）：NULL=非草稿/未尝试；0=session_id 已回填但本地空间绑定未完成（保留 prepared 同 cmid 幂等重试）；1=绑定完成且 owner 已迁移
  queue_item_id TEXT,                     -- 官方 /chat/ queued 受理标识
  error_code TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ix_chat_dispatch_owner ON business_chat_dispatch (account_id, owner_type, owner_id, status, created_at);
-- 同 ID 同摘要幂等返回既有状态、异摘要拒绝（CHAT_DISPATCH_CONFLICT）；accepted 历史行不阻止新发送；
-- 仅 dispatching/unknown 的 edit_resend 阻止会话删除；unknown 只显式 reconcile（§8.14），不自动重发。

CREATE TABLE business_pending_reply (     -- 产品执行轮：官方 reply_id 贯穿执行/HITL/计费/审计；interrupt 同样使用 run_state
  reply_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  space_id TEXT,
  model_id TEXT,
  billable INTEGER NOT NULL CHECK (billable IN (0,1)),
  batch_state TEXT NOT NULL CHECK (batch_state IN ('yes','no','unknown')),
  admission_status TEXT NOT NULL CHECK (admission_status IN ('in_progress','accepted','rejected','unknown')),
  rejection_code TEXT,
  run_state TEXT NOT NULL CHECK (run_state IN ('running','awaiting_permission','resumed','waiting_admission','admission_rejected','terminal')),
  stop_reason TEXT,
  expires_at TEXT,
  local_version INTEGER NOT NULL DEFAULT 1,  -- 本地执行版本（术语表 A.2.4）：本地状态 CAS 轴，每次状态更新递增；与云端 state_version 不同轴，互不充当对方 CAS 值
  worked_ms INTEGER NOT NULL DEFAULT 0,     -- 净执行时长累计毫秒（术语表 A.2.4，2026-12-01 五轮反馈）：挂起等待不计；随 schema 直建
  segment_started_at TEXT,                  -- 当前段起点墙钟（执行段内为段起点；段外挂起/终态为 NULL），随 schema 直建
  monitor_json TEXT,                        -- 本轮监控证据快照；NULL 表示历史未记录（§8.16）
  close_intent TEXT,                        -- 统一封账（RoundCloseCoordinator）意图标记；batch unknown 不可达时保留
  close_finished_reason TEXT,
  started_at TEXT NOT NULL,
  committed_at TEXT,                        -- 财务封账完成时刻（settle outbox ack 后）
  terminal_at TEXT,                         -- 终态落定时刻
  owner_pid INTEGER,                        -- 随 schema 直建：轮次归属内核进程 pid（§11.8）；NULL=未登记
  owner_epoch TEXT,                         -- 随 schema 直建：归属进程启动墙钟（pid 复用鉴别）
  round_kind TEXT NOT NULL DEFAULT 'chat' CHECK (round_kind IN ('chat','auxiliary'))
);

CREATE TABLE business_settle_outbox (
  id TEXT PRIMARY KEY,
  reply_id TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','acked','dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL, created_at TEXT NOT NULL,
  round_kind TEXT NOT NULL DEFAULT 'chat' CHECK (round_kind IN ('chat','auxiliary'))
);

CREATE TABLE business_chat_attachment (   -- 附件元数据按 owner（draft/session）登记；引用式落点不复制文件（2026-11-29 聊天窗口重设计登记，§11.6）
  account_id TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('draft','session')),
  owner_id TEXT NOT NULL,
  attachment_id TEXT PRIMARY KEY,
  registration_origin TEXT NOT NULL DEFAULT 'upload' CHECK (registration_origin IN ('upload','tool')),
  entry_kind TEXT NOT NULL DEFAULT 'file' CHECK (entry_kind IN ('file','directory')),
  real_path TEXT NOT NULL,
  device_id TEXT NOT NULL,
  file_identity TEXT NOT NULL,            -- canonical path＋device＋平台文件 id/inode＋size/mtime_ns；重验身份以此为准
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  added_at TEXT NOT NULL,
  availability TEXT,                      -- 存在性/可读性核验结论
  preview_kind TEXT,                      -- 内置预览类型分派（§11.7）
  status TEXT NOT NULL CHECK (status IN ('selected','validating','ready','attached','checking','stale','denied','removed')),
  removed_at TEXT
);
CREATE INDEX ix_chat_attachment_owner ON business_chat_attachment (account_id, owner_type, owner_id, status);
-- 同 owner 活跃引用上限 50：selected/validating/ready/attached/checking/stale 计数，denied/removed 不计；
-- 同 device+real_path 去重不重复计数；模型读取走官方 Toolkit 工具 read_attachment（§11.6）。

CREATE TABLE business_chat_attachment_ref ( -- 消息块↔附件多对多引用（UI 唯一真源：按官方消息块 ID 关联，不解析文本前缀）
  attachment_id TEXT NOT NULL REFERENCES business_chat_attachment(attachment_id) ON DELETE CASCADE,
  source_message_id TEXT NOT NULL,
  source_block_id TEXT NOT NULL,
  client_message_id TEXT,
  PRIMARY KEY (attachment_id, source_message_id, source_block_id)
);
CREATE INDEX ix_attachment_ref_message
  ON business_chat_attachment_ref (source_message_id, source_block_id);

CREATE TABLE business_session_branch (      -- 消息级分支来源与幂等（2026-12-28 登记，US-CLI-215，§8.14.1）
  branch_request_id TEXT PRIMARY KEY,       -- 分支请求幂等键（renderer 生成 UUID）
  account_id TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  source_agent_id TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  source_title TEXT NOT NULL,               -- 分支时刻源任务显示标题快照（源删除后回链仍可显示）
  target_session_id TEXT,                   -- 官方新会话 ID（创建后立即回填）
  target_agent_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('preparing','created')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_session_branch_target ON business_session_branch (target_session_id)
  WHERE target_session_id IS NOT NULL;

CREATE TABLE business_branch_inherited_round ( -- 分支继承历史的只读终态证据（2026-12-28 登记，US-CLI-215，§8.14.1）
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  terminal_at TEXT NOT NULL,
  worked_ms INTEGER NOT NULL DEFAULT 0 CHECK (worked_ms >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, message_id)
);

CREATE TABLE business_attachment_grant (  -- 单次授权（术语表 A.2.4）：附件预览/系统打开/预览联网/编辑共用一张表
  grant_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL REFERENCES business_chat_attachment(attachment_id) ON DELETE CASCADE,
  operation TEXT NOT NULL CHECK (operation IN ('preview','system_open','preview_network','edit')),
  target_hash TEXT NOT NULL,              -- 必含文件身份＋operation＋policy_version；preview_network 另含规范化目标 URL 的 SHA-256
  target_url_hash TEXT,                   -- 仅 preview_network：绑定目标 URL，逐跳重验
  policy_version INTEGER NOT NULL,
  nonce_hash TEXT NOT NULL,               -- main 生成高熵 nonce，内核只落哈希
  status TEXT NOT NULL CHECK (status IN ('issued','consumed','expired','revoked')),
  expires_at TEXT NOT NULL,               -- 初版 TTL：preview/system_open/preview_network/edit 5 分钟（edit 为经验值，不开放配置面）
  consumed_at TEXT,
  audit_id TEXT,
  preview_session_id TEXT,                -- preview：main 生成，issue+consume 后同一行写入，协议处理器校验不重复消费
  parent_grant_id TEXT                    -- preview_network：绑定的 parent preview 授权
);
CREATE UNIQUE INDEX uq_grant_nonce ON business_attachment_grant (account_id, nonce_hash);
CREATE INDEX ix_grant_attachment ON business_attachment_grant (attachment_id, status, expires_at);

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
-- <<< 聊天执行域结束

-- 能力启停本机真源（§3.11.1，2026-12-08 用户裁定：每设备独立，无云端同步）。
-- 无行＝未初始化＝已安装即启用；显式停用写 enabled=0 并持久化；卸载/升级/重启/换账号均不改不删已有行。
CREATE TABLE business_capability_state (
  capability_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  source TEXT NOT NULL CHECK (source IN ('install_default','discovery_default','user')),
  updated_at TEXT NOT NULL                -- 本地 UTC ISO8601（§8.17.3 时间契约）
);

CREATE TABLE system_preference_cache (
  account_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,             -- {model:{pref_version,value}}（capability 域已随云端偏好退役）
  pref_version INTEGER NOT NULL,         -- 本地缓存修订号，不混作两个云端版本
  pending_write_json TEXT NOT NULL DEFAULT '{}', -- 按 model 存待覆盖值与本地写入 ID/时间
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
  model_id TEXT,                         -- 2026-12-30 定义域扩展：空＝沿用账号当前默认模型
  expires_at TEXT,                       -- 到期日期（当天结束后失效，存次日 00:00 本地时区对应 UTC）；空＝不到期
  output_mode TEXT NOT NULL DEFAULT 'new_session' CHECK (output_mode IN ('new_session','merged')),
  merged_session_id TEXT,                -- 合并输出模式的任务会话（首次执行写入；改空间或改回独立清空）
  unattended INTEGER NOT NULL DEFAULT 1 CHECK (unattended IN (0,1)), -- 执行授权：1＝无人值守自动放行；0＝沿用账号默认权限档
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
  protocol TEXT NOT NULL CHECK (protocol IN ('openai','anthropic','systemone')),
  base_url TEXT NOT NULL,
  upstream_model TEXT NOT NULL,
  context_size INTEGER NOT NULL CHECK (context_size >= 1024),
  supports_thinking INTEGER NOT NULL DEFAULT 0,
  purpose TEXT NOT NULL DEFAULT 'chat' CHECK (purpose IN ('chat','embedding','decision')), -- 用途维度（2026-12-23，ADR-034；2026-12 决策用途扩展）：chat=对话，embedding=向量（含本地档），decision=决策（协议仅 systemone）
  dimensions INTEGER CHECK (dimensions IS NULL OR dimensions > 0), -- 向量维度（2026-12-23，ADR-034）：向量用途本地档必填正整数，对话用途为 NULL
  enabled INTEGER NOT NULL DEFAULT 1,
  credential_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
