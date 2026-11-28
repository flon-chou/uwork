CREATE TABLE business_byok_call_record (
  id VARCHAR(12) PRIMARY KEY,
  reply_id VARCHAR(64) NOT NULL,
  account_id VARCHAR(12) NOT NULL, device_id VARCHAR(12) NOT NULL,
  request_id VARCHAR(64) NOT NULL, request_digest CHAR(64) NOT NULL,
  retry_seq INT NOT NULL DEFAULT 0,
  protocol VARCHAR(16) NOT NULL CHECK (protocol IN ('openai','anthropic')),
  upstream_host VARCHAR(255) NOT NULL,
  model_id VARCHAR(96) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('admitted','streaming','ended','failed','interrupted')),
  usage_precision VARCHAR(12) NOT NULL CHECK (usage_precision IN ('measured','unknown')),
  input_tokens BIGINT, output_tokens BIGINT, cache_read_tokens BIGINT, cache_write_tokens BIGINT,
  is_stream TINYINT(1) NOT NULL DEFAULT 0,
  error_class VARCHAR(32), http_status INT, duration_ms INT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  finished_at TIMESTAMP(6),
  UNIQUE KEY uq_byok_call (request_id, retry_seq),
  INDEX ix_byok_call_account (account_id, created_at)
) ENGINE=InnoDB;
