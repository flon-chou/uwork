-- V2 会话域（运营端双入口计划 T2，软件设计 §2.7.1/§7.10）：
-- business_auth_session.channel 标记登录会话所属入口域——user=公共登录方式签发，admin=运营登录端点签发。
-- 存量会话一律回落 user（管理端不再接受公共会话）；refresh 轮换沿稳定会话行续签，域不漂移。
ALTER TABLE business_auth_session
  ADD COLUMN channel VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (channel IN ('user','admin'));
