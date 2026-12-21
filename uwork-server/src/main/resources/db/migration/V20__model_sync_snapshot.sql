-- 清空存量能力标签属破坏性数据操作：库里确有运营标注过的能力标签时，未显式授权则整条迁移在任何建表/写入前拒绝；
-- 没有可清的标签（新库、空目录）时不涉及数据销毁，无须授权。
DROP PROCEDURE IF EXISTS uwork_v20_require_authorized;
DELIMITER //
CREATE PROCEDURE uwork_v20_require_authorized()
BEGIN
  DECLARE v_labeled INT DEFAULT 0;
  SELECT COUNT(*) INTO v_labeled
  FROM business_model_channel c
  JOIN JSON_TABLE(c.model_catalog, '$[*]' COLUMNS (capabilities JSON PATH '$.capabilities')) e
  WHERE e.capabilities IS NOT NULL;
  IF v_labeled > 0 AND '${commercial_reset_authorized}' <> 'true' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'V20 清空存量能力标签须显式授权';
  END IF;
END//
DELIMITER ;
CALL uwork_v20_require_authorized();
DROP PROCEDURE uwork_v20_require_authorized;

CREATE TABLE business_model_sync_snapshot (
  model_id VARCHAR(96) PRIMARY KEY,
  upstream_model_id VARCHAR(96) NOT NULL,
  name VARCHAR(128), description TEXT,
  provider VARCHAR(64), inference_provider VARCHAR(64),
  capabilities_raw JSON, capabilities_norm JSON,
  operator_overrides JSON NOT NULL DEFAULT (JSON_OBJECT()),
  context_window BIGINT, max_input_tokens BIGINT, max_output_tokens BIGINT,
  max_reasoning_tokens BIGINT, reasoning_max_input_tokens BIGINT, reasoning_max_output_tokens BIGINT,
  request_modality JSON NOT NULL, response_modality JSON NOT NULL,
  features JSON NOT NULL,
  published_time VARCHAR(64), equivalent_snapshot JSON, offline_info JSON,
  prices_raw JSON NOT NULL,
  synced_at TIMESTAMP(6) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE business_model_sync_diff (
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','discarded')),
  candidate_snapshot JSON NOT NULL, diff_json JSON NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  decided_by VARCHAR(64), decided_at TIMESTAMP(6),
  INDEX ix_sync_diff_model (model_id, status)
) ENGINE=InnoDB;

DROP PROCEDURE IF EXISTS uwork_v20_clear_capabilities;
DELIMITER //
CREATE PROCEDURE uwork_v20_clear_capabilities()
BEGIN
  -- JSON_TABLE 字符串与渠道列显式统一排序规则，兼容 utf8mb4_unicode_ci。
  UPDATE business_model_channel c
  JOIN (
    SELECT c2.id channel_id,
           ROW_NUMBER() OVER w rn,
           JSON_ARRAYAGG(JSON_REMOVE(JSON_EXTRACT(c2.model_catalog,
             CONCAT('$[', e.ord - 1, ']')), '$.capabilities')) OVER w catalog
    FROM business_model_channel c2
    JOIN JSON_TABLE(c2.model_catalog, '$[*]' COLUMNS (ord FOR ORDINALITY)) e
    WINDOW w AS (PARTITION BY c2.id ORDER BY e.ord
      ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
  ) rebuilt ON rebuilt.channel_id COLLATE utf8mb4_bin = c.id COLLATE utf8mb4_bin AND rebuilt.rn = 1
  SET c.model_catalog = rebuilt.catalog;
END//
DELIMITER ;
CALL uwork_v20_clear_capabilities();
DROP PROCEDURE uwork_v20_clear_capabilities;
