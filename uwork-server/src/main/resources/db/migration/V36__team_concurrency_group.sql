-- V36 团队并发组（2026-12-27 登记；软件设计 §5.5.2、data-model §2.7.1）：
-- business_settle_batch 新增 concurrency_group（可空）：同非空并发组的运行中批次
-- 共享 1 个顶层并发名额（团队成员轮共占 1 席），各批次仍独立计量封账；
-- 仅新增列，不触碰既有表结构与数据，存量行保持 NULL（各自独立占席）。
ALTER TABLE business_settle_batch
  ADD COLUMN concurrency_group VARCHAR(64) NULL AFTER round_kind;
