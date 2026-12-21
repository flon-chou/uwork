-- 忙闲时段移除「法定节假日按空闲」语义：holiday_as_idle 列退役（本阶段不实现节假日，另立事项）。
-- 破坏性结构操作：placeholder price_time_band_holiday_drop_authorized 默认 false；
-- 表内存在时段行且未授权时在任何结构或数据改写前失败；空库可直接迁移；仅删列，不删时段行与其它列。
DROP PROCEDURE IF EXISTS uwork_v25_require_time_band_holiday_drop_authorized;
DELIMITER //
CREATE PROCEDURE uwork_v25_require_time_band_holiday_drop_authorized()
BEGIN
  DECLARE bands INT DEFAULT 0;
  SELECT COUNT(*) INTO bands FROM business_provider_price_time_band;
  IF bands > 0 AND '${price_time_band_holiday_drop_authorized}' <> 'true' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'V25 移除忙闲时段 holiday_as_idle 列须显式授权（price_time_band_holiday_drop_authorized）';
  END IF;
END//
DELIMITER ;
CALL uwork_v25_require_time_band_holiday_drop_authorized();
DROP PROCEDURE uwork_v25_require_time_band_holiday_drop_authorized;

ALTER TABLE business_provider_price_time_band DROP COLUMN holiday_as_idle;
