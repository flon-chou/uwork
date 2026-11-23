-- V3 首个运营账号种子（运营端双入口计划 T1／D-1 裁定，软件设计 §7.10「部署与初始化」）。
-- 账号只能经注册产生（D-04 不动）：直接建号仅限本迁移一次；后续运营账号由本账号在管理端 /ops/accounts
-- 对已注册账号授权产生，脚本 scripts/dev/operator.sh 随之退役。
-- password_hash：Argon2id（§7.5 唯一算法，与 PasswordHasher 同款参数 64MB/3 轮/4 线程）。
-- 初始口令明文仅登记于软件设计 §7.10，属未发布期初始化值，首登后改密。
INSERT INTO business_account (id, primary_email, email_verified_at, password_hash, display_name,
  platform_role, status)
VALUES ('ops000000001', 'super@uwork.io', NOW(6),
  '$argon2id$v=19$m=65536,t=3,p=4$xZUnFqi7VDvwpL2fIowg0g$ETLIuRzOIbjxy/kTWyA102OP4A5sXMoZhX+Fdm1QsHs',
  '平台运营', 'operator', 'active');

-- bootstrap 审计（确定性/可重复/可审计）：actor_type='system'、actor_id='bootstrap'（先例=原 operator.sh）。
INSERT INTO system_audit_event (id, actor_type, actor_id, action, subject_type, subject_id, outcome, metadata)
VALUES ('auditbootstr', 'system', 'bootstrap', 'operator.bootstrap', 'account', 'ops000000001', 'success',
  JSON_OBJECT('platform_role', 'operator'));
