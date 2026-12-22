-- V30 平台默认模型配置与辅助轮标识（2026-12-23 登记；data-model §2.7.1；ADR-034/ADR-032）：
-- ① 新增 system_model_defaults（DDL 真源=data-model §2.7.1 系统段）：版本化行保存平台级默认
--    记忆模型与向量模型，无种子行（未配置由无行表达）；
-- ② business_settle_batch 新增 round_kind（默认 chat，存量行按默认回填）：chat=聊天轮
--    （含官方内部唤醒/委派轮），auxiliary=轮外辅助轮；
-- ③ 仅新增表与列，不改写既有表结构、不触碰既有数据、历史账务、调用记录与价格快照。
CREATE TABLE system_model_defaults (
  version INT PRIMARY KEY,
  memory_model_id VARCHAR(96) NOT NULL,
  embedding_model_id VARCHAR(96) NOT NULL,
  updated_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

ALTER TABLE business_settle_batch
  ADD COLUMN round_kind VARCHAR(16) NOT NULL DEFAULT 'chat'
    CHECK (round_kind IN ('chat','auxiliary')) AFTER space_id;
