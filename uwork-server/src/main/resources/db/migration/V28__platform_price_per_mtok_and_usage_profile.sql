-- 平台价统一为积分/百万 token 并落平台用量画像初始权重（software-design §2.7.1、ADR-030）：
-- ① 五个平台价列改名 *_credits_per_mtok 并扩到 DECIMAL(16,6)（整数位 10 位容纳 ×1000 后的值域），存量值 ×1000；
-- ② 规范化供应商原价单位（去首尾空白后的 每百万tokens 统一为标准字面量），非受控单位中止；
-- ③ 新增 system_usage_profile 并写入初始种子行 version=1（综合评估预设 0.60/0.40/0/0）；
-- ④ 不动供应商原价数值、system_exchange_ratio、历史账务与调用记录。
ALTER TABLE business_model_price_version
  RENAME COLUMN input_uncached_credits_per_ktok TO input_uncached_credits_per_mtok,
  RENAME COLUMN cache_read_credits_per_ktok TO cache_read_credits_per_mtok,
  RENAME COLUMN cache_write_credits_per_ktok TO cache_write_credits_per_mtok,
  RENAME COLUMN output_credits_per_ktok TO output_credits_per_mtok,
  RENAME COLUMN thinking_output_credits_per_ktok TO thinking_output_credits_per_mtok;

ALTER TABLE business_model_price_version
  MODIFY COLUMN input_uncached_credits_per_mtok DECIMAL(16,6),
  MODIFY COLUMN cache_read_credits_per_mtok DECIMAL(16,6),
  MODIFY COLUMN cache_write_credits_per_mtok DECIMAL(16,6),
  MODIFY COLUMN output_credits_per_mtok DECIMAL(16,6),
  MODIFY COLUMN thinking_output_credits_per_mtok DECIMAL(16,6);

UPDATE business_model_price_version SET
  input_uncached_credits_per_mtok = input_uncached_credits_per_mtok * 1000,
  cache_read_credits_per_mtok = cache_read_credits_per_mtok * 1000,
  cache_write_credits_per_mtok = cache_write_credits_per_mtok * 1000,
  output_credits_per_mtok = output_credits_per_mtok * 1000,
  thinking_output_credits_per_mtok = thinking_output_credits_per_mtok * 1000;

UPDATE business_provider_price_version SET price_unit = '每百万tokens' WHERE TRIM(price_unit) = '每百万tokens';

-- 非受控单位必须中止：受控值校验上线后这些模型将无法再发布原价，迁移不能留下半态
DROP PROCEDURE IF EXISTS uwork_v28_require_supported_price_unit;
DELIMITER //
CREATE PROCEDURE uwork_v28_require_supported_price_unit()
BEGIN
  DECLARE unsupported INT DEFAULT 0;
  SELECT COUNT(*) INTO unsupported
  FROM business_provider_price_version WHERE price_unit <> '每百万tokens';
  IF unsupported > 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'V28 存在非每百万tokens 的原价单位，须先人工归一后再迁移';
  END IF;
END//
DELIMITER ;
CALL uwork_v28_require_supported_price_unit();
DROP PROCEDURE uwork_v28_require_supported_price_unit;

CREATE TABLE system_usage_profile (
  version INT PRIMARY KEY,
  input_weight DECIMAL(9,6) NOT NULL,
  output_weight DECIMAL(9,6) NOT NULL,
  cache_read_weight DECIMAL(9,6) NOT NULL,
  cache_write_weight DECIMAL(9,6) NOT NULL,
  updated_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK (input_weight >= 0 AND output_weight >= 0 AND cache_read_weight >= 0 AND cache_write_weight >= 0),
  CHECK (ABS(input_weight + output_weight + cache_read_weight + cache_write_weight - 1) < 0.000001)
) ENGINE=InnoDB;

INSERT INTO system_usage_profile
  (version, input_weight, output_weight, cache_read_weight, cache_write_weight, updated_by)
VALUES (1, 0.600000, 0.400000, 0.000000, 0.000000, 'system-seed');
