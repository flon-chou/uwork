-- 阶段 4 思考档位适配：上游同步快照承载支持档位与预置默认档（运营覆盖沿用 operator_overrides）；
-- 业务覆盖层默认档改可空并允许 xhigh。不改写既有运营配置值，不触碰历史账务与调用记录。
ALTER TABLE business_model_sync_snapshot
  ADD COLUMN thinking_levels JSON NULL AFTER capabilities_norm,
  ADD COLUMN default_level VARCHAR(8) NULL AFTER thinking_levels;

ALTER TABLE business_model_overlay
  MODIFY COLUMN default_level VARCHAR(8) NULL DEFAULT NULL;
