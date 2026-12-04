-- V16 第三方条目图标登记（软件设计 §2.7.1 DDL 镜像、§3.17 端点登记，2026-12-04 图标整改 D1）。
-- 目录搜索逐条下载上游图标→注册 business_capability_icon→记本表；同 source+external_id 复用去重。
-- 导入/刷新先查本表，再查能力级 icon_key，命中即复用；asset 本体仍在 ArtifactStore icons/ 相对键。
-- 保留口径：本轮不做定时回收；后续回收须同时排除能力级 icon_key、版本 capability_json.icon_key 与本表引用。

CREATE TABLE business_capability_external_icon (
  source_type VARCHAR(16) NOT NULL,
  external_id VARCHAR(255) NOT NULL,
  icon_key VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (source_type, external_id),
  INDEX ix_external_icon_key (icon_key)
) ENGINE=InnoDB;