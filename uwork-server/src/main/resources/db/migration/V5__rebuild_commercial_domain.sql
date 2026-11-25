-- V5 商业化域清空与重建：普通启动与普通迁移拒绝，仅专用重置命令显式授权后执行。
DROP PROCEDURE IF EXISTS uwork_require_commercial_reset;
DELIMITER //
CREATE PROCEDURE uwork_require_commercial_reset()
BEGIN
  IF ${commercial_reset_authorized} = 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commercial_reset_authorized=false';
  END IF;
END//
DELIMITER ;
CALL uwork_require_commercial_reset();
DROP PROCEDURE uwork_require_commercial_reset;

SET FOREIGN_KEY_CHECKS = 0;

DELETE FROM system_reconcile_run;
DELETE FROM business_gateway_call_record;
DELETE FROM business_diagnostic_event;
DELETE FROM business_usage_record;
DELETE FROM business_settle_batch;
DELETE FROM business_refund;
DELETE FROM business_invoice;
DELETE FROM business_order;
DELETE FROM business_subscription;
DELETE FROM business_credit_lot;
DELETE FROM business_billing_subject;
DELETE FROM business_model_time_band;
DELETE FROM business_model_price;
DELETE FROM business_provider_price;
DELETE FROM business_model_preference;
DELETE FROM business_billing_item;
DELETE FROM business_discount_rule;
DELETE FROM business_exchange_rate;

DROP TABLE IF EXISTS business_credit_ledger_entry;
DROP TABLE IF EXISTS business_plan_version_limit;
DROP TABLE IF EXISTS business_plan_version;
DROP TABLE IF EXISTS business_plan_snapshot;
DROP TABLE IF EXISTS business_plan;
DROP TABLE IF EXISTS business_model_overlay;
DROP TABLE IF EXISTS business_model_channel;

ALTER TABLE business_order
    CHANGE COLUMN plan_version_id plan_snapshot_id VARCHAR(12) NOT NULL;
ALTER TABLE business_subscription
    CHANGE COLUMN plan_version_id plan_snapshot_id VARCHAR(12) NOT NULL;
ALTER TABLE business_credit_lot
    ADD COLUMN plan_snapshot_id VARCHAR(12),
    ADD INDEX ix_credit_lot_plan_snapshot (plan_snapshot_id);

UPDATE business_organization_member_quota SET used_credits = 0;
UPDATE business_organization_policy SET allowed_model_ids = NULL;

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

CREATE TABLE business_model_channel (
  id VARCHAR(12) PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  provider VARCHAR(32) NOT NULL,
  custom_base_url VARCHAR(512),
  custom_protocol VARCHAR(16) CHECK (custom_protocol IN ('openai','anthropic')),
  api_key_cipher VARBINARY(1024) NOT NULL,
  model_catalog JSON NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  last_probe_at TIMESTAMP(6),
  last_probe_ok TINYINT(1),
  last_probe_http_status INT,
  last_probe_latency_ms INT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_model_overlay (
  model_id VARCHAR(96) PRIMARY KEY,
  is_available TINYINT(1) NOT NULL DEFAULT 0,
  default_level VARCHAR(8) NOT NULL DEFAULT 'medium',
  default_window_ratio DECIMAL(4,2) NOT NULL DEFAULT 0.50
    CHECK (default_window_ratio BETWEEN 0.30 AND 0.90),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_plan (
  id VARCHAR(12) PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(128) NOT NULL,
  audience VARCHAR(16) NOT NULL CHECK (audience IN ('personal','organization','trial')),
  status VARCHAR(16) NOT NULL DEFAULT 'disabled' CHECK (status IN ('active','disabled')),
  price DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'CNY' CHECK (currency = 'CNY'),
  billing_cycle VARCHAR(16) NOT NULL CHECK (billing_cycle IN ('one_time','monthly','yearly')),
  credits_included DECIMAL(20,4) NOT NULL,
  bonus_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  validity_days INT,
  seat_count INT,
  config_version INT NOT NULL DEFAULT 1 CHECK (config_version >= 1),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_plan_code (code),
  CHECK (
    (audience = 'organization' AND seat_count IS NOT NULL AND seat_count > 0)
    OR (audience IN ('personal','trial') AND seat_count IS NULL)
  )
) ENGINE=InnoDB;

CREATE TABLE business_plan_snapshot (
  id VARCHAR(12) PRIMARY KEY,
  plan_id VARCHAR(12) NOT NULL,
  config_version INT NOT NULL CHECK (config_version >= 1),
  name VARCHAR(128) NOT NULL,
  audience VARCHAR(16) NOT NULL CHECK (audience IN ('personal','organization','trial')),
  price DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL CHECK (currency = 'CNY'),
  billing_cycle VARCHAR(16) NOT NULL CHECK (billing_cycle IN ('one_time','monthly','yearly')),
  credits_included DECIMAL(20,4) NOT NULL,
  bonus_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  validity_days INT,
  seat_count INT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX ix_plan_snapshot_plan (plan_id, config_version),
  CHECK (
    (audience = 'organization' AND seat_count IS NOT NULL AND seat_count > 0)
    OR (audience IN ('personal','trial') AND seat_count IS NULL)
  )
) ENGINE=InnoDB;

CREATE TRIGGER plan_snapshot_no_update BEFORE UPDATE ON business_plan_snapshot
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_plan_snapshot is immutable';
CREATE TRIGGER plan_snapshot_no_delete BEFORE DELETE ON business_plan_snapshot
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_plan_snapshot is immutable';

INSERT INTO system_audit_event
  (id, actor_type, actor_id, action, subject_type, subject_id, outcome, metadata)
VALUES
  ('auditrst0001', 'system', 'commercial-reset', 'commercial.domain.reset',
   'system', 'commercial-domain', 'success', JSON_OBJECT('migration', 5));

SET FOREIGN_KEY_CHECKS = 1;
