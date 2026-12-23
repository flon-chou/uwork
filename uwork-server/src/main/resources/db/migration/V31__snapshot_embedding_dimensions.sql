-- V31 向量模型维度运营补齐（2026-12-23 登记，迁移目录当前最大 V30；data-model §2.7.1；ADR-035）：
-- business_model_sync_snapshot 新增可空列 embedding_dimensions（上游同步的向量维度；NULL＝上游未提供）；
-- 运营补齐值存既有 operator_overrides.embedding_dimensions（JSON 列，无需 DDL）。
-- 只增列，不改写既有数据与表结构、不触碰历史账务、调用记录与价格快照；不写种子行。
ALTER TABLE business_model_sync_snapshot
  ADD COLUMN embedding_dimensions INT NULL AFTER operator_overrides;
