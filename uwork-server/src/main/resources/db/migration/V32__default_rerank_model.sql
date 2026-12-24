-- V32 平台默认模型新增默认重排模型（2026-12 模型描述/计价形态/重排纠正版；data-model §2.7.1）：
-- system_model_defaults 新增 rerank_model_id，空串表示未配置；只增列，不改写既有行、历史账务、调用记录与价格快照。
ALTER TABLE system_model_defaults
  ADD COLUMN rerank_model_id VARCHAR(96) NOT NULL DEFAULT '' AFTER embedding_model_id;
