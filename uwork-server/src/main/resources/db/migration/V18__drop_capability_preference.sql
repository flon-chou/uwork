-- 能力启停真源改为客户端本地（每设备独立，§3.11.1，2026-12-08 用户裁定）：
-- 云端能力偏好表与 GET/PUT /api/v1/me/capability-preferences 一并退役。
-- 旧云端停用意图不导入（意图不可推断）；组织策略仍读 /api/v1/me/organization。
DROP TABLE IF EXISTS business_capability_preference;
