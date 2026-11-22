-- 前置：CREATE DATABASE uwork_cloud CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
-- 约定：连接时区 UTC（time_zone='+00:00'）；InnoDB；时间列 TIMESTAMP(6) 存 UTC。

-- ===== 系统 =====
CREATE TABLE system_auth_config (
  version INT PRIMARY KEY,
  login_methods JSON NOT NULL,
  registration JSON NOT NULL,
  login_page JSON NOT NULL,
  updated_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE system_audit_event (
  id VARCHAR(12) PRIMARY KEY,
  occurred_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('account','operator','system','device')),
  actor_id VARCHAR(64) NOT NULL,
  action VARCHAR(64) NOT NULL,
  subject_type VARCHAR(32), subject_id VARCHAR(64),
  outcome VARCHAR(16) NOT NULL CHECK (outcome IN ('success','denied','error')),
  source_device VARCHAR(12),            -- 端侧事件来源设备
  batch_id VARCHAR(12),                 -- 端侧上送批次
  chain_index INT,                      -- 批内序号（链位置）
  entry_hash CHAR(64),                  -- 本条哈希（端侧链）
  prev_hash CHAR(64),                   -- 前条哈希
  metadata JSON NOT NULL,               -- 不含提示词与文件正文
  UNIQUE KEY uq_audit_chain (source_device, chain_index)   -- 设备链位置唯一（T04；§3.5 整改计划；系统事件 source_device 为 NULL 不受限）
) ENGINE=InnoDB;
CREATE INDEX ix_audit_time ON system_audit_event (occurred_at);
CREATE INDEX ix_audit_subject ON system_audit_event (subject_type, subject_id);
CREATE INDEX ix_audit_batch ON system_audit_event (batch_id, chain_index);

CREATE TABLE system_email_config (              -- 邮件配置（US-PLT-19；2026-11-20 阶段 3 Q-5 裁定登记）
  version INT PRIMARY KEY,                      -- 版本化行：version 递增，最新行即当前生效配置
  provider_type VARCHAR(16) NOT NULL CHECK (provider_type IN ('smtp','api')),
  connection JSON NOT NULL,                     -- host/port 等连接参数（§7.13 email.connection）
  credential_cipher BLOB NOT NULL,              -- 信封加密凭证，永不回显（先例 api_key_cipher）
  from_domain VARCHAR(253) NOT NULL,
  from_display VARCHAR(64) NOT NULL,
  updated_by VARCHAR(64) NOT NULL,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE system_pricing_config (            -- 公告配置（T12；2026-11-20 底座整改 §3.6 登记）
  version INT PRIMARY KEY,                      -- 版本化行：version 递增，最新行即当前生效配置
  announcements JSON NOT NULL,                  -- 公告内容与展示参数；无凭据、无正文
  updated_by VARCHAR(64) NOT NULL,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE system_reconcile_run (             -- 对账任务结果（T09；2026-11-20 底座整改 §3.5 登记）
  id VARCHAR(12) PRIMARY KEY,
  job_kind VARCHAR(16) NOT NULL CHECK (job_kind IN ('daily','hourly','unpaired')),
  period_key VARCHAR(16) NOT NULL,              -- 周期标识：日 YYYY-MM-DD／小时 YYYY-MM-DDTHH（UTC）
  status VARCHAR(16) NOT NULL CHECK (status IN ('running','succeeded','failed')),
  scan_cursor JSON,                             -- 有界扫描游标；崩溃后可续扫
  lease_owner VARCHAR(64),                      -- 双实例工作领取
  lease_expires_at TIMESTAMP(6),                -- 租期；超期可被重新领取
  result_meta JSON NOT NULL,                    -- 元数据汇总与差异引用；不含请求/响应正文
  started_at TIMESTAMP(6) NOT NULL,
  finished_at TIMESTAMP(6),
  UNIQUE KEY uq_reconcile_run (job_kind, period_key)
) ENGINE=InnoDB;

-- ===== 身份 =====
CREATE TABLE business_account (
  id VARCHAR(12) PRIMARY KEY,
  primary_email VARCHAR(320) NOT NULL,          -- 归一后小写存储；唯一性靠 collation ci
  email_verified_at TIMESTAMP(6) NOT NULL,
  phone VARCHAR(32), phone_verified_at TIMESTAMP(6),
  phone_active_key VARCHAR(32) GENERATED ALWAYS AS (IF(phone IS NULL, NULL, phone)) STORED,
  password_hash VARCHAR(255),
  display_name VARCHAR(64) NOT NULL,
  avatar_url VARCHAR(512),
  platform_role VARCHAR(16) NOT NULL DEFAULT 'none' CHECK (platform_role IN ('none','operator')),
  status VARCHAR(16) NOT NULL CHECK (status IN ('active','locked','disabled','merged')),
  merged_into VARCHAR(12),
  policy_version INT NOT NULL DEFAULT 1,
  locked_until TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_account_email (primary_email),
  UNIQUE KEY uq_account_phone (phone_active_key),
  CONSTRAINT ck_account_merged CHECK ((status='merged') = (merged_into IS NOT NULL))
) ENGINE=InnoDB;

CREATE TABLE business_account_identity (
  id VARCHAR(12) PRIMARY KEY,
  account_id VARCHAR(12) NOT NULL,
  provider VARCHAR(16) NOT NULL CHECK (provider IN ('email','phone','wechat')),
  external_id VARCHAR(191) NOT NULL,
  app_id VARCHAR(64),
  openid VARCHAR(191),
  verified_at TIMESTAMP(6) NOT NULL,
  metadata JSON NOT NULL,
  UNIQUE KEY uq_identity_provider (provider, external_id),   -- 同 provider 同标识唯一
  UNIQUE KEY uq_identity_openid (app_id, openid),            -- NULL 可多行
  INDEX ix_identity_account (account_id)
) ENGINE=InnoDB;

CREATE TABLE business_registration_ticket (
  id VARCHAR(12) PRIMARY KEY,
  token_hash CHAR(64) NOT NULL,
  channel VARCHAR(16) NOT NULL CHECK (channel IN ('email_code','password_reset','phone','wechat','bind')),
  target VARCHAR(191) NOT NULL,
  payload JSON NOT NULL,
  attempt_count INT NOT NULL DEFAULT 0,
  human_verification_digest CHAR(64),    -- 人机验证证明摘要（T12；§3.6 整改计划）：仅摘要防并发重复使用，原始 token 不落库
  expires_at TIMESTAMP(6) NOT NULL,
  consumed_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_reg_ticket_token (token_hash),
  UNIQUE KEY uq_reg_ticket_hv (human_verification_digest),   -- NULL（未启用）可多行
  INDEX ix_reg_ticket_expiry (expires_at)
) ENGINE=InnoDB;

CREATE TABLE business_auth_session (
  id VARCHAR(12) PRIMARY KEY,            -- 一次登录生命周期的稳定标识（2026-11-20 底座整改 T02）
  account_id VARCHAR(12) NOT NULL,
  device_id VARCHAR(12),                 -- 桌面会话必填，网关拒绝无设备绑定的会话
  policy_version INT NOT NULL,           -- 会话签发时策略版本；正常刷新不更新
  expires_at TIMESTAMP(6) NOT NULL,      -- 30 天滚动推进（与 refresh 消费同事务更新）
  revoked_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX ix_auth_session_account (account_id)
) ENGINE=InnoDB;

CREATE TABLE business_auth_refresh_token (     -- 轮换历史（2026-11-20 底座整改 T02 登记）
  id VARCHAR(12) PRIMARY KEY,
  session_id VARCHAR(12) NOT NULL,       -- 引用稳定会话；会话撤销即全部失效
  token_hash CHAR(64) NOT NULL,
  parent_id VARCHAR(12),                 -- 轮换链前驱
  consumed_at TIMESTAMP(6),              -- 原子消费；复用检测依据
  expires_at TIMESTAMP(6) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_refresh_token (token_hash),
  INDEX ix_refresh_session (session_id)
) ENGINE=InnoDB;

CREATE TABLE business_account_deletion_request (
  id VARCHAR(12) PRIMARY KEY,
  account_id VARCHAR(12) NOT NULL,
  execute_after TIMESTAMP(6) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('pending','executed','canceled')),
  reason TEXT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_email_reuse_blocklist (
  email_hash CHAR(64) PRIMARY KEY,
  blocked_until TIMESTAMP(6) NOT NULL,
  reason VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE business_account_merge_log (
  id VARCHAR(12) PRIMARY KEY,
  primary_account_id VARCHAR(12) NOT NULL,
  merged_account_id VARCHAR(12) NOT NULL,
  evidence_hash CHAR(64) NOT NULL,
  rollback_until TIMESTAMP(6) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

-- ===== 组织 =====
CREATE TABLE business_organization (
  id VARCHAR(12) PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  credit_code VARCHAR(32),
  owner_account_id VARCHAR(12) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('active','suspended','dissolved')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_membership (
  id VARCHAR(12) PRIMARY KEY,
  organization_id VARCHAR(12) NOT NULL,
  account_id VARCHAR(12) NOT NULL,
  role VARCHAR(16) NOT NULL CHECK (role IN ('owner','admin','member')),
  status VARCHAR(16) NOT NULL CHECK (status IN ('invited','active','suspended','leaving','left')),
  membership_version INT NOT NULL DEFAULT 1,
  joined_at TIMESTAMP(6), left_at TIMESTAMP(6),
  owner_unique VARCHAR(12) GENERATED ALWAYS AS
    (IF(role='owner' AND status IN ('active','leaving'), organization_id, NULL)) STORED,
  membership_org_unique VARCHAR(12) GENERATED ALWAYS AS
    (IF(status IN ('active','suspended','leaving'), account_id, NULL)) STORED,
  UNIQUE KEY uq_membership (organization_id, account_id),
  UNIQUE KEY uq_membership_one_owner (owner_unique),     -- 一组织一在任 owner
  UNIQUE KEY uq_membership_one_org_per_account (membership_org_unique)  -- P-3 裁定：MVP 单组织归属（2026-11-07 源文档同步增补，US-ENT-15）——一账号同一时刻至多一个占用态归属（active/suspended/leaving）
) ENGINE=InnoDB;

CREATE TABLE business_organization_invitation (
  id VARCHAR(12) PRIMARY KEY,
  organization_id VARCHAR(12) NOT NULL,
  invited_email VARCHAR(320) NOT NULL,
  role VARCHAR(16) NOT NULL CHECK (role IN ('admin','member')),
  token_hash CHAR(64) NOT NULL,
  invited_by VARCHAR(12) NOT NULL,
  expires_at TIMESTAMP(6) NOT NULL,
  accepted_by VARCHAR(12),
  accepted_at TIMESTAMP(6),
  status VARCHAR(16) NOT NULL CHECK (status IN ('pending','accepted','expired','revoked')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  pending_unique VARCHAR(704) GENERATED ALWAYS AS
    (IF(status='pending', CONCAT(organization_id, ':', invited_email), NULL)) STORED,
  UNIQUE KEY uq_invitation_token (token_hash),
  UNIQUE KEY uq_invitation_pending (pending_unique)      -- 同组织同邮箱仅一条待接受
) ENGINE=InnoDB;

CREATE TABLE business_organization_space (
  id VARCHAR(12) PRIMARY KEY,             -- 云端生成，客户端不得自造组织空间 ID
  organization_id VARCHAR(12) NOT NULL,
  name VARCHAR(128) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived','deleted')),
  version INT NOT NULL DEFAULT 1,
  created_by VARCHAR(12) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  live_name VARCHAR(128) GENERATED ALWAYS AS (IF(status<>'deleted', name, NULL)) STORED,
  UNIQUE KEY uq_org_space_name (organization_id, live_name),
  INDEX ix_org_space_sync (organization_id, updated_at, id)
) ENGINE=InnoDB;

CREATE TABLE business_organization_policy (
  organization_id VARCHAR(12) PRIMARY KEY,
  allowed_capability_ids JSON,
  allowed_model_ids JSON,
  custom_capability_disabled TINYINT(1) NOT NULL DEFAULT 0,
  max_effort_level VARCHAR(8),                          -- D-13 已决不约束：保留预留位，默认 NULL 不启用
  max_window_ratio DECIMAL(4,2),                        -- 同上
  max_concurrent_runs INT,
  monthly_credit_limit DECIMAL(20,4)
) ENGINE=InnoDB;

CREATE TABLE business_organization_member_quota (
  id VARCHAR(12) PRIMARY KEY,
  organization_id VARCHAR(12) NOT NULL,
  account_id VARCHAR(12) NOT NULL,
  period CHAR(7) NOT NULL,
  quota_credits DECIMAL(20,4) NOT NULL,
  used_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  CHECK (quota_credits >= 0 AND used_credits >= 0 AND used_credits <= quota_credits),
  UNIQUE KEY uq_org_member_quota (organization_id, account_id, period)
) ENGINE=InnoDB;

-- ===== 计费 =====
CREATE TABLE business_plan (
  id VARCHAR(12) PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  audience VARCHAR(16) NOT NULL CHECK (audience IN ('personal','organization','trial')),
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  UNIQUE KEY uq_plan_code (code)
) ENGINE=InnoDB;

CREATE TABLE business_plan_version (
  id VARCHAR(12) PRIMARY KEY,
  plan_id VARCHAR(12) NOT NULL,
  version INT NOT NULL,
  price DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'CNY',
  billing_cycle VARCHAR(16) NOT NULL CHECK (billing_cycle IN ('one_time','monthly','yearly')),
  credits_included DECIMAL(20,4) NOT NULL,
  bonus_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  validity_days INT, seat_count INT,
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  published_at TIMESTAMP(6),
  UNIQUE KEY uq_plan_version (plan_id, version)
) ENGINE=InnoDB;

CREATE TABLE business_plan_version_limit (
  id VARCHAR(12) PRIMARY KEY,
  plan_version_id VARCHAR(12) NOT NULL,
  limit_key VARCHAR(64) NOT NULL,
  limit_value DECIMAL(12,4) NOT NULL,
  UNIQUE KEY uq_plan_limit (plan_version_id, limit_key)
) ENGINE=InnoDB;

CREATE TABLE business_subscription (
  id VARCHAR(12) PRIMARY KEY,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  plan_version_id VARCHAR(12) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('active','past_due','canceled','expired')),
  period_start TIMESTAMP(6), period_end TIMESTAMP(6),
  auto_renew TINYINT(1) NOT NULL DEFAULT 0,
  revision INT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  active_unique VARCHAR(29) GENERATED ALWAYS AS
    (IF(status IN ('active','past_due'), CONCAT(owner_type, ':', owner_id), NULL)) STORED,
  UNIQUE KEY uq_subscription_active (active_unique)     -- active/past_due 均占用；不能代替版本校验
) ENGINE=InnoDB;

CREATE TABLE business_order (
  id VARCHAR(12) PRIMARY KEY,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  plan_version_id VARCHAR(12) NOT NULL,
  out_trade_no VARCHAR(64) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'CNY',
  fx_rate_snapshot DECIMAL(12,6),
  status VARCHAR(24) NOT NULL CHECK (status IN ('created','paid','payment_conflict','refunding','refunded','closed')),
  order_type VARCHAR(16) NOT NULL DEFAULT 'first' CHECK (order_type IN ('first','renewal','upgrade')),
  subscription_id VARCHAR(12),           -- one_time 为 NULL；试用转正式记录试用订阅 ID
  expected_subscription_revision INT,   -- 有目标订阅必填；无订阅 first 用 NULL 表达预期空位
  business_key VARCHAR(128) NOT NULL,     -- 同业务意图幂等，不等同于支付渠道号
  purchase_context JSON NOT NULL,
  renewal_period_end TIMESTAMP(6),       -- 催缴目标周期（不随订阅顺延改变）
  renewal_attempt_date DATE,             -- UTC 自然日；同周期同日仅一笔
  fulfillment_at TIMESTAMP(6),           -- 权益/批次入账完成；重复回调只回读
  conflict_reason VARCHAR(64),           -- 已支付但版本/资格冲突，人工处置，不自动退款
  fulfillment_owner_type VARCHAR(16), fulfillment_owner_id VARCHAR(12), -- 建团回调后的实际主体
  paid_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_order_trade_no (out_trade_no),
  UNIQUE KEY uq_order_business (business_key),
  UNIQUE KEY uq_order_renewal_day (subscription_id, renewal_period_end, renewal_attempt_date),
  CHECK (expected_subscription_revision IS NULL OR expected_subscription_revision >= 1),
  CHECK (status <> 'payment_conflict' OR (paid_at IS NOT NULL AND conflict_reason IS NOT NULL))
) ENGINE=InnoDB;

CREATE TABLE business_refund (
  id VARCHAR(12) PRIMARY KEY,
  order_id VARCHAR(12) NOT NULL,
  credit_lot_id VARCHAR(12),
  amount DECIMAL(12,2) NOT NULL,
  reason TEXT,
  status VARCHAR(16) NOT NULL CHECK (status IN ('pending','approved','returned','rejected')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_invoice (
  id VARCHAR(12) PRIMARY KEY,
  order_id VARCHAR(12) NOT NULL,
  invoice_type VARCHAR(16) NOT NULL CHECK (invoice_type IN ('general','special')),
  title VARCHAR(128) NOT NULL,
  tax_no VARCHAR(32),
  status VARCHAR(16) NOT NULL CHECK (status IN ('pending','issued','reversed')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_billing_subject (
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen')), -- frozen 为主体治理禁用，不冻结/预占积分
  version BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_type, owner_id)                    -- 行锁即同主体串行化锚（§5.5.3）
) ENGINE=InnoDB;

CREATE TABLE business_credit_lot (
  id VARCHAR(12) PRIMARY KEY,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  source VARCHAR(16) NOT NULL CHECK (source IN ('purchase','bonus','refund','grant','trial','compensation')),
  amount DECIMAL(20,4) NOT NULL CHECK (amount > 0),
  remaining DECIMAL(20,4) NOT NULL CHECK (remaining >= 0),
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','void','expired')),
  expires_at TIMESTAMP(6),
  rate_snapshot JSON NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX ix_credit_lot_owner_expiry (owner_type, owner_id, expires_at)
) ENGINE=InnoDB;

CREATE TABLE business_credit_ledger_entry (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  lot_id VARCHAR(12),
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  entry_type VARCHAR(16) NOT NULL CHECK (entry_type IN ('grant','consume','refund','expire','adjust','transfer','reverse')),
  delta DECIMAL(20,4) NOT NULL,
  balance_after DECIMAL(20,4) NOT NULL,
  ref_type VARCHAR(32) NOT NULL, ref_id VARCHAR(64) NOT NULL,
  rate_version INT NOT NULL CHECK (rate_version >= 1),
  transfer_group_id VARCHAR(12), merge_group_id VARCHAR(12),
  idempotency_key VARCHAR(128) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_ledger_idempotency (idempotency_key)
) ENGINE=InnoDB;

CREATE TRIGGER ledger_no_update BEFORE UPDATE ON business_credit_ledger_entry
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_credit_ledger_entry is append-only';
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON business_credit_ledger_entry
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_credit_ledger_entry is append-only';

CREATE TABLE business_settle_batch (
  reply_id VARCHAR(64) PRIMARY KEY,       -- 预检先登记 open；同轮永不另建批次
  account_id VARCHAR(12) NOT NULL, device_id VARCHAR(12) NOT NULL,
  auth_session_id VARCHAR(12) NOT NULL,
  space_id VARCHAR(12) NOT NULL,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  membership_version INT, quota_period CHAR(7),
  status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','closing','closed')),  -- closing：结束请求后拒绝新调用、在途收尾中（T08；§3.4 整改计划）
  stop_reason VARCHAR(32) CHECK (stop_reason IN ('credit_exhausted','quota_exhausted','permission_revoked','expired','error')), -- 非 NULL 禁止新调用/工具
  rate_version INT NOT NULL CHECK (rate_version >= 1),
  rules_version INT NOT NULL CHECK (rules_version >= 1),
  rules_snapshot JSON NOT NULL,          -- 许可、并发、重试收费、一次轮次最低费规则
  pricing_snapshot JSON NOT NULL,        -- 当轮允许模型四维价/时段/非 token 项/计价版本
  accrued_credits DECIMAL(20,4) NOT NULL DEFAULT 0 CHECK (accrued_credits >= 0), -- 累计确认应计
  settled_credits DECIMAL(20,4) NOT NULL DEFAULT 0 CHECK (settled_credits >= 0), -- 用户累计实扣
  platform_covered_credits DECIMAL(20,4) NOT NULL DEFAULT 0 CHECK (platform_covered_credits >= 0),
  finished_reason VARCHAR(24) CHECK (finished_reason IN ('completed','error','interrupted','partial_due_to_credit')),
  usage_digest CHAR(64),
  opened_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at TIMESTAMP(6) NOT NULL, last_activity_at TIMESTAMP(6) NOT NULL,
  settled_at TIMESTAMP(6),                -- 封账时间，不代表此刻才扣减
  CHECK (accrued_credits = settled_credits + platform_covered_credits),
  CHECK ((status IN ('open','closing') AND settled_at IS NULL) OR (status='closed' AND settled_at IS NOT NULL)),
  INDEX ix_settle_subject_open (owner_type, owner_id, status)
) ENGINE=InnoDB;

CREATE TABLE business_usage_record (
  id VARCHAR(12) PRIMARY KEY,
  reply_id VARCHAR(64) NOT NULL,
  request_id VARCHAR(64) NOT NULL, retry_seq INT NOT NULL DEFAULT 0,
  model_id VARCHAR(96) NOT NULL,
  seq INT NOT NULL,                       -- 同一次尝试的明细序号，累计快照更新而非重复相加
  source VARCHAR(24) NOT NULL CHECK (source IN ('model_call','compaction','memory','title','embedding','rerank','asr','other')),
  `precision` VARCHAR(12) NOT NULL CHECK (`precision` IN ('measured','estimated','unknown')),
  is_billable TINYINT(1) NOT NULL DEFAULT 1,
  input_tokens BIGINT, output_tokens BIGINT,
  cache_read_tokens BIGINT, cache_write_tokens BIGINT, -- NULL=未知，不冒充 0
  has_thinking TINYINT(1) NOT NULL DEFAULT 0,
  provider_request_id VARCHAR(128),
  non_token_items JSON NOT NULL,
  pricing_snapshot JSON NOT NULL,
  raw_credits DECIMAL(20,8),              -- 确认用量的未取整应计；estimated 不扣用户
  charged_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  platform_covered_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_usage_record (request_id, retry_seq, seq),
  INDEX ix_usage_reply (reply_id)
) ENGINE=InnoDB;

-- ===== 定价 =====
CREATE TABLE business_provider_price (
  id VARCHAR(12) PRIMARY KEY,
  provider VARCHAR(32) NOT NULL, model_id VARCHAR(96) NOT NULL,
  currency CHAR(3) NOT NULL,
  input_per_mtok DECIMAL(12,4) NOT NULL, output_per_mtok DECIMAL(12,4) NOT NULL,
  cache_read_per_mtok DECIMAL(12,4) NOT NULL DEFAULT 0, cache_write_per_mtok DECIMAL(12,4) NOT NULL DEFAULT 0,
  source_url VARCHAR(512), verified_at TIMESTAMP(6),
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6),
  UNIQUE KEY uq_provider_price (provider, model_id, currency, effective_from)
) ENGINE=InnoDB;

CREATE TABLE business_model_price (
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  provider VARCHAR(32) NOT NULL,
  cache_in_prompt_tokens TINYINT(1) NOT NULL DEFAULT 0,
  rate_version INT NOT NULL,
  input_credits_per_ktok DECIMAL(12,4) NOT NULL,
  output_credits_per_ktok DECIMAL(12,4) NOT NULL,
  cache_read_credits_per_ktok DECIMAL(12,4) NOT NULL DEFAULT 0,
  cache_write_credits_per_ktok DECIMAL(12,4) NOT NULL DEFAULT 0,
  min_charge_credits DECIMAL(12,4) NOT NULL DEFAULT 0,
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6),
  UNIQUE KEY uq_model_price (model_id, rate_version)
) ENGINE=InnoDB;

CREATE TABLE business_model_time_band (   -- 分时计价规则（REQ-BILLING-11）
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  band_start TIME NOT NULL,               -- 时段起（支持跨零点：band_start > band_end）
  band_end TIME NOT NULL,
  weekdays JSON NOT NULL,                 -- 星期范围 [1..7]，空数组=每天
  pricing_mode VARCHAR(16) NOT NULL CHECK (pricing_mode IN ('multiplier','absolute')),
  multiplier DECIMAL(6,4),                -- multiplier 模式：对基础四维单价的统一系数（如 0.5）
  input_credits_per_ktok DECIMAL(12,4),   -- absolute 模式：四维时段单价
  output_credits_per_ktok DECIMAL(12,4),
  cache_read_credits_per_ktok DECIMAL(12,4),
  cache_write_credits_per_ktok DECIMAL(12,4),
  rate_version INT NOT NULL CHECK (rate_version >= 1),
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6),
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','retired')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX ix_time_band_model (model_id, rate_version, effective_from)
) ENGINE=InnoDB;
-- 约束语义（应用层与 CI 校验）：multiplier 模式四维绝对列必须为 NULL，absolute 模式反之；
-- 同一 model_id + rate_version 下时段带不得重叠（含跨零点展平后比较）——重叠检测在发布服务端做，
-- 不用数据库唯一键表达（跨零点与 weekdays 组合无法用生成列唯一键干净表达）；
-- 结算匹配顺序：命中的多条规则按 (生效区间最新, multiplier 更小) 取第一条，无命中用基础价。

CREATE TABLE business_model_overlay (
  model_id VARCHAR(96) PRIMARY KEY,
  is_available TINYINT(1) NOT NULL DEFAULT 1,
  source VARCHAR(16) NOT NULL DEFAULT 'platform' CHECK (source IN ('platform','custom')),
  display_group VARCHAR(32), sort_order INT NOT NULL DEFAULT 0,
  default_level VARCHAR(8) NOT NULL DEFAULT 'medium',       -- 逐模型默认档（D-15：管理端可配）
  default_window_ratio DECIMAL(4,2) NOT NULL DEFAULT 0.50,  -- 逐模型默认窗口比例（D-15 新增）
  level_map JSON NOT NULL,
  thinking_ineffective_risk TINYINT(1) NOT NULL DEFAULT 0,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_model_preference (
  account_id VARCHAR(12) PRIMARY KEY,
  default_preset VARCHAR(16) NOT NULL DEFAULT 'balanced',
  defaults JSON NOT NULL,
  overrides JSON NOT NULL,
  pref_version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_billing_item (
  id VARCHAR(12) PRIMARY KEY,
  item_key VARCHAR(64) NOT NULL,
  rate_version INT NOT NULL,
  credits_per_unit DECIMAL(12,4) NOT NULL,
  unit VARCHAR(16) NOT NULL DEFAULT 'count',
  effective_from TIMESTAMP(6) NOT NULL,
  UNIQUE KEY uq_billing_item (item_key, rate_version)
) ENGINE=InnoDB;

CREATE TABLE business_discount_rule (
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  kind VARCHAR(24) NOT NULL CHECK (kind IN ('batch','nightly','promo')),
  discount_ratio DECIMAL(6,4) NOT NULL,
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_exchange_rate (
  currency CHAR(3) NOT NULL, period_month CHAR(7) NOT NULL,
  rate_to_cny DECIMAL(12,6) NOT NULL,
  PRIMARY KEY (currency, period_month)
) ENGINE=InnoDB;

-- ===== 模型网关（自研；DECISION-22/24） =====
CREATE TABLE business_device (
  id VARCHAR(12) PRIMARY KEY,
  account_id VARCHAR(12),
  public_key_fingerprint CHAR(64) NOT NULL,
  name VARCHAR(64), platform VARCHAR(16),
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  last_seen_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_device_account_key (account_id, public_key_fingerprint)   -- 账号内指纹唯一（T03；§3.2 整改计划）：吊销后同指纹不复用新建设备
) ENGINE=InnoDB;

CREATE TABLE business_model_channel (
  id VARCHAR(12) PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  provider VARCHAR(32) NOT NULL,
  base_url VARCHAR(512) NOT NULL,
  api_key_cipher VARBINARY(1024) NOT NULL,             -- 信封加密，永不回显
  priority INT NOT NULL DEFAULT 0,
  weight INT NOT NULL DEFAULT 1,
  retry_policy JSON NOT NULL,
  param_mapping JSON NOT NULL,                         -- 思考参数白名单与原生映射（数据非代码）
  model_catalog JSON NOT NULL,                         -- 承载 model_id 列表（平台统一目录）
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_gateway_token (
  id VARCHAR(12) PRIMARY KEY,
  device_id VARCHAR(12) NOT NULL,
  token_hash CHAR(64) NOT NULL,
  rate_limit JSON NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  expires_at TIMESTAMP(6), revoked_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_gateway_token (token_hash),
  INDEX ix_gateway_token_device (device_id)
) ENGINE=InnoDB;

CREATE TABLE business_gateway_call_record (
  id VARCHAR(12) PRIMARY KEY,
  reply_id VARCHAR(64) NOT NULL,
  account_id VARCHAR(12) NOT NULL, device_id VARCHAR(12) NOT NULL,
  auth_session_id VARCHAR(12) NOT NULL,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL, quota_period CHAR(7),
  channel_id VARCHAR(12) NOT NULL,
  model_id VARCHAR(96) NOT NULL, upstream_model_id VARCHAR(96),
  request_id VARCHAR(64) NOT NULL, upstream_request_id VARCHAR(128),
  request_digest CHAR(64) NOT NULL,        -- 同请求 ID 不允许替换模型/归属/请求内容
  retry_seq INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL CHECK (status IN ('admitted','streaming','ended','failed','interrupted','unknown')),
  usage_precision VARCHAR(12) NOT NULL CHECK (usage_precision IN ('measured','estimated','unknown')),
  usage_revision INT NOT NULL DEFAULT 0,
  input_tokens BIGINT, output_tokens BIGINT,
  cache_read_tokens BIGINT, cache_write_tokens BIGINT, reasoning_tokens BIGINT,
  observed_credits DECIMAL(20,8) NOT NULL DEFAULT 0, -- 未记账的在途累计观测估值，只供守卫
  final_usage_json JSON,                 -- 网关取得的上游最终原生 usage，无正文
  pricing_snapshot JSON NOT NULL,        -- 调用时刻命中价及上游成本价版本
  upstream_cost DECIMAL(20,8), upstream_currency CHAR(3), -- 实际成本独立于用户实扣
  is_billable TINYINT(1) NOT NULL DEFAULT 1,
  error_class VARCHAR(32), http_status INT,
  duration_ms INT, is_stream TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  observed_at TIMESTAMP(6), finished_at TIMESTAMP(6), accounted_at TIMESTAMP(6),
  UNIQUE KEY uq_gateway_call (request_id, retry_seq),
  INDEX ix_gateway_call_reply (reply_id),
  INDEX ix_gateway_call_subject (owner_type, owner_id, accounted_at, status),
  INDEX ix_gateway_call_time (created_at)
) ENGINE=InnoDB;

-- ===== 目录与专家 =====
CREATE TABLE business_capability_preference (
  account_id VARCHAR(12) PRIMARY KEY,
  enabled_capability_ids JSON NOT NULL,
  pref_version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_capability (
  capability_id VARCHAR(12) PRIMARY KEY,
  kind VARCHAR(16) NOT NULL CHECK (kind IN ('skill','connector','plugin')),
  publisher VARCHAR(32) NOT NULL,
  display_name VARCHAR(128) NOT NULL,
  summary TEXT,
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_capability_version (
  id VARCHAR(12) PRIMARY KEY,
  capability_id VARCHAR(12) NOT NULL,
  version VARCHAR(32) NOT NULL,
  archive_sha256 CHAR(64) NOT NULL,
  archive_url VARCHAR(512) NOT NULL,
  signature VARCHAR(512) NOT NULL,
  permissions JSON NOT NULL,
  manifest JSON NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  published_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_capability_version (capability_id, version)
) ENGINE=InnoDB;

CREATE TABLE business_expert (
  expert_id VARCHAR(12) PRIMARY KEY,
  kind VARCHAR(16) NOT NULL DEFAULT 'expert' CHECK (kind IN ('expert','team')),
  display_name VARCHAR(128) NOT NULL,
  icon_url VARCHAR(512), summary TEXT,
  publisher VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_expert_version (
  id VARCHAR(12) PRIMARY KEY,
  expert_id VARCHAR(12) NOT NULL,
  definition_version INT NOT NULL,
  definition_hash CHAR(64) NOT NULL,
  bindings JSON NOT NULL,
  permissions JSON NOT NULL,
  authorization_requirements JSON NOT NULL,
  team_config JSON,
  persona TEXT NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  published_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_expert_version (expert_id, definition_version)
) ENGINE=InnoDB;

-- ===== 诊断（US-PLT-17 聚合；2026-11-23 阶段 5 Q-5 裁定登记——D-1 闭环）=====
CREATE TABLE business_diagnostic_event (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  account_id VARCHAR(12) NOT NULL,
  source_device VARCHAR(12) NOT NULL,
  event_type VARCHAR(32) NOT NULL,          -- param_ineffective / empty_output / thinking_risk（§9.5 防线枚举）
  model_id VARCHAR(64) NOT NULL,
  channel_id VARCHAR(32) NOT NULL,
  finish_reason VARCHAR(32) NOT NULL,       -- 完成原因分型（timeout/interrupted/complete），不断言错因
  detail_json JSON NOT NULL,                -- 元数据级白名单字段（如空正文两码区分、标记来源），无正文（REQ-QUALITY-04）
  occurred_at TIMESTAMP(6) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  KEY idx_diag_model_time (model_id, occurred_at),
  KEY idx_diag_event_type (event_type, occurred_at)
) ENGINE=InnoDB;

-- ===== 体验套餐种子（DECISION-29 初始值：1000 积分/30 天/全部公开模型——数值承载于版本行，代码不写死） =====
-- 初始状态 draft：启用发放须运营经管理面发布（配置驱动；发布后注册自动发放，US-PLT-10/P-9）
INSERT INTO business_plan (id, code, audience, status) VALUES ('pln0000trial', 'trial-default', 'trial', 'draft');
INSERT INTO business_plan_version (id, plan_id, version, price, currency, billing_cycle,
  credits_included, bonus_credits, validity_days, seat_count, status)
  VALUES ('plv0000trial', 'pln0000trial', 1, 0, 'CNY', 'one_time', 1000, 0, 30, NULL, 'draft');
