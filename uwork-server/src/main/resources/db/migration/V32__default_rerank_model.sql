-- V32 默认重排模型（2026-12-24 登记；data-model §2.7.1）：system_model_defaults 新增
-- rerank_model_id（空串＝未配置，沿用记忆/向量默认模型存储约定）；仅增列，不改写既有数据。
ALTER TABLE system_model_defaults
  ADD COLUMN rerank_model_id VARCHAR(96) NOT NULL DEFAULT '' AFTER embedding_model_id;
