-- V10 轮契约扩列（2026-11-29 聊天窗口重设计；软件设计 §5.5.1/§5.5.2-0/4 修订登记）：
-- business_settle_batch 增补执行态四列——
--   session_id：轮所属官方会话（内核 reply_id 之外的第二归属锚；历史行可空，新预检强制非空）
--   execution_state：顶层执行状态（容量释放以本列为准：转 awaiting_permission/waiting_admission/
--     terminal 即释放 max_concurrent_runs 名额；财务状态 status 仍走 open→closing→closed）
--   state_version：执行态乐观锁版本（execution-state 转换 CAS 必填）
--   closing_since：进入 closing 的时刻（close 同事务写入；轮读轮询间隔切换依据）
ALTER TABLE business_settle_batch
  ADD COLUMN session_id VARCHAR(64) NULL,
  ADD COLUMN execution_state VARCHAR(24) NOT NULL DEFAULT 'running'
    CHECK (execution_state IN ('running','awaiting_permission','waiting_admission','terminal')),
  ADD COLUMN state_version BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN closing_since TIMESTAMP(6) NULL;

-- 历史行回填：closed/closing、已停止或租期已过的轮一律收敛为 terminal（不占执行容量、
-- 守卫拒绝新调用）；其余在途 open 轮保持 running。
UPDATE business_settle_batch
SET execution_state = CASE
  WHEN status IN ('closed','closing') OR stop_reason IS NOT NULL OR expires_at < NOW(6)
  THEN 'terminal' ELSE 'running' END;

-- 主体×执行态×租期索引：预检容量计数（running 且未过期）与恢复扫描走本索引
CREATE INDEX ix_settle_execution
  ON business_settle_batch (owner_type, owner_id, execution_state, expires_at);
