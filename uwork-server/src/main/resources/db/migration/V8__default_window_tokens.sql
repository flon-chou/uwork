-- 默认窗口从比例改为 tokens（software-design §9.4；2026-11-29 裁定）：
-- business_model_overlay 不再存储默认窗口比例；平台默认按 context_size 计算
-- default_window_tokens = min(200000, floor(context_size × 0.90)) 经 /v1/models 下发，
-- 用户既有 window_tokens 偏好不迁移、不覆盖。
ALTER TABLE business_model_overlay
  DROP COLUMN default_window_ratio;
