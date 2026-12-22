-- 清理 per-ktok 运行态定价快照（升级前生成、缺少新单位字段 input_uncached_credits_per_mtok），运行时继续拒绝旧格式快照。
-- 仅清理 business_settle_batch 中非终态运行轮次（open/closing）的旧格式快照行；历史账务（business_usage_record）、
-- 调用记录（business_gateway_call_record）、账本与已封账轮次（closed）的价格快照一律不动。
-- 若旧格式运行态轮次存在非零账务金额或关联 usage_record / gateway_call_record，删除会触碰账务/调用记录：
-- 即使已授权也中止并报告，不自动处理（须人工处置）。
-- placeholder per_ktok_pricing_snapshot_cleanup_authorized 默认 false；存在待清理旧格式运行态快照且未授权时在任何改写前失败。
DROP PROCEDURE IF EXISTS uwork_v29_require_per_ktok_cleanup_authorized;
DELIMITER //
CREATE PROCEDURE uwork_v29_require_per_ktok_cleanup_authorized()
BEGIN
  DECLARE legacy INT DEFAULT 0;
  DECLARE linked INT DEFAULT 0;
  SELECT COUNT(*) INTO legacy
  FROM business_settle_batch
  WHERE status IN ('open', 'closing')
    AND JSON_CONTAINS_PATH(pricing_snapshot, 'one', '$.models.*.input_uncached_credits_per_mtok') = 0;
  IF legacy > 0 AND '${per_ktok_pricing_snapshot_cleanup_authorized}' <> 'true' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'V29 清理旧格式定价快照须显式授权（per_ktok_pricing_snapshot_cleanup_authorized）';
  END IF;
  IF legacy > 0 THEN
    SELECT COUNT(*) INTO linked
    FROM business_settle_batch b
    WHERE b.status IN ('open', 'closing')
      AND JSON_CONTAINS_PATH(b.pricing_snapshot, 'one', '$.models.*.input_uncached_credits_per_mtok') = 0
      AND (b.accrued_credits <> 0 OR b.settled_credits <> 0 OR b.platform_covered_credits <> 0
        OR EXISTS (SELECT 1 FROM business_usage_record u WHERE u.reply_id = b.reply_id)
        OR EXISTS (SELECT 1 FROM business_gateway_call_record c WHERE c.reply_id = b.reply_id));
    IF linked > 0 THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'V29 存在关联账务或调用记录的旧格式运行态轮次，须人工处置（不触碰账务与调用记录）';
    END IF;
    DELETE FROM business_settle_batch
    WHERE status IN ('open', 'closing')
      AND JSON_CONTAINS_PATH(pricing_snapshot, 'one', '$.models.*.input_uncached_credits_per_mtok') = 0;
  END IF;
END//
DELIMITER ;
CALL uwork_v29_require_per_ktok_cleanup_authorized();
DROP PROCEDURE uwork_v29_require_per_ktok_cleanup_authorized;
