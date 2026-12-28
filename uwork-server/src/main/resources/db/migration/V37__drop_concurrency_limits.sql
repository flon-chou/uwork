-- V37 顶层执行并发上限全链路移除（2026-12-28 产品裁定；软件设计 §5.5.2、data-model §2.7.1）：
-- 个人与组织均不再限制同一计费主体同时运行的任务轮数；组织策略并发列与团队并发组列删除。
-- 破坏性结构操作：placeholder concurrency_limit_drop_authorized 默认 false；
-- 两表任一存在行且未授权时在任何结构改写前失败；空库可直接迁移。
DROP PROCEDURE IF EXISTS uwork_v37_require_concurrency_limit_drop_authorized;
DELIMITER //
CREATE PROCEDURE uwork_v37_require_concurrency_limit_drop_authorized()
BEGIN
  DECLARE settle_rows INT DEFAULT 0;
  DECLARE policy_rows INT DEFAULT 0;
  SELECT COUNT(*) INTO settle_rows FROM business_settle_batch;
  SELECT COUNT(*) INTO policy_rows FROM business_organization_policy;
  IF (settle_rows > 0 OR policy_rows > 0)
      AND '${concurrency_limit_drop_authorized}' <> 'true' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'V37 移除顶层并发上限相关列须显式授权（concurrency_limit_drop_authorized）';
  END IF;
END//
DELIMITER ;
CALL uwork_v37_require_concurrency_limit_drop_authorized();
DROP PROCEDURE uwork_v37_require_concurrency_limit_drop_authorized;

ALTER TABLE business_organization_policy
  DROP COLUMN max_concurrent_runs;

ALTER TABLE business_settle_batch
  DROP COLUMN concurrency_group;
