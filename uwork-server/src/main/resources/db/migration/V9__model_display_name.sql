-- 模型显示名统一由业务覆盖层承载；NULL 表示按 model_id 自动命名。
ALTER TABLE business_model_overlay
  ADD COLUMN display_name VARCHAR(96) NULL;
