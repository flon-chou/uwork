-- 默认思考档取值收敛为平台五档 low/medium/high/xhigh/max 加 NULL（思考关闭由开关承担）。
-- 升级前遗留的自动默认值（medium、设计未登记的 off 等非平台档位值）视为未配置，改写为 NULL。
-- 该改写属破坏性数据操作：守卫默认拒绝，存在遗留值且未显式授权（placeholder model_level_reset_authorized）时在任何数据改写前失败；
-- 无遗留值的新库或空库可直接迁移；只置 NULL，不改写其他列，不触碰历史账务、调用记录与价格快照。
DROP PROCEDURE IF EXISTS uwork_v22_require_level_reset_authorized;
DELIMITER //
CREATE PROCEDURE uwork_v22_require_level_reset_authorized()
BEGIN
  DECLARE legacy INT DEFAULT 0;
  SELECT COUNT(*) INTO legacy
  FROM business_model_overlay
  WHERE default_level IS NOT NULL AND default_level NOT IN ('low', 'high', 'xhigh', 'max');
  IF legacy > 0 AND '${model_level_reset_authorized}' <> 'true' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'V22 重置遗留默认思考档须显式授权（model_level_reset_authorized）';
  END IF;
END//
DELIMITER ;
CALL uwork_v22_require_level_reset_authorized();
DROP PROCEDURE uwork_v22_require_level_reset_authorized;

UPDATE business_model_overlay
SET default_level = NULL
WHERE default_level IS NOT NULL AND default_level NOT IN ('low', 'high', 'xhigh', 'max');
