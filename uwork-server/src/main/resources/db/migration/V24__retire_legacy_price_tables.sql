-- 阶段 5 价格三层：存量价格清空与旧表/死表退役（D28/§6.2-6.3）。
-- 清空旧价格表（business_model_price、business_provider_price、business_model_time_band），
-- 退役旧价格表与死表（business_model_time_band、business_discount_rule、business_exchange_rate）。
-- 历史账单、调用记录、账本与价格快照一律不动。
-- 破坏性数据/结构操作：placeholder price_legacy_reset_authorized 默认 false；
-- 旧价格表或死表存在数据且未授权时，在任何数据改写前失败；空库（无存量价格）可直接迁移。
DROP PROCEDURE IF EXISTS uwork_v24_require_price_legacy_reset_authorized;
DELIMITER //
CREATE PROCEDURE uwork_v24_require_price_legacy_reset_authorized()
BEGIN
  DECLARE legacy INT DEFAULT 0;
  SELECT (SELECT COUNT(*) FROM business_model_price)
       + (SELECT COUNT(*) FROM business_provider_price)
       + (SELECT COUNT(*) FROM business_model_time_band)
       + (SELECT COUNT(*) FROM business_discount_rule)
       + (SELECT COUNT(*) FROM business_exchange_rate)
    INTO legacy;
  IF legacy > 0 AND '${price_legacy_reset_authorized}' <> 'true' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'V24 清空存量价格并退役旧表须显式授权（price_legacy_reset_authorized）';
  END IF;
END//
DELIMITER ;
CALL uwork_v24_require_price_legacy_reset_authorized();
DROP PROCEDURE uwork_v24_require_price_legacy_reset_authorized;

DELETE FROM business_model_price;
DELETE FROM business_provider_price;
DELETE FROM business_model_time_band;

DROP TABLE IF EXISTS business_model_price;
DROP TABLE IF EXISTS business_provider_price;
DROP TABLE IF EXISTS business_model_time_band;
DROP TABLE IF EXISTS business_discount_rule;
DROP TABLE IF EXISTS business_exchange_rate;
