-- V11 stop_reason 域扩展（2026-11-30 审查登记；聊天窗口重设计 Task 4 P2-1，设计 §11.4 表注）：
-- 当前设计 §11.4：云端积分耗尽终态使用 partial_due_to_credit，无法定位具体停止原因
-- （预检冻结快照之外、云端无独立原因证据）时，内核以 billing_stopped 安全值收尾；
-- billing_stopped 是云端 stop_reason 安全值，不是 AgentScope 官方 finished_reason。
-- 云端须接受该值落库（否则 close 400、outbox 永久退避）。V1 内联 CHECK 无显式约束名，MySQL 8 自动命名为
-- business_settle_batch_chk_3（迁移链重放确定性命名，经 information_schema 核证）；
-- 已应用迁移不可改（§2.7.1 铁律），故 V11 先删后建同名约束扩域。
ALTER TABLE business_settle_batch DROP CHECK business_settle_batch_chk_3;

ALTER TABLE business_settle_batch
  ADD CONSTRAINT business_settle_batch_chk_3
  CHECK (stop_reason IS NULL OR stop_reason IN
    ('credit_exhausted','quota_exhausted','permission_revoked','expired','error','billing_stopped'));
