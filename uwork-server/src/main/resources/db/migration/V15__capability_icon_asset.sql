-- V15 能力图标资产注册表＋能力级图标键（软件设计 §2.7.1 目标镜像、§3.17 端点登记，2026-12-02 登记）。
-- 资产本体落 ArtifactStore baseDir 下 icons/{icon_key}.{ext} 相对键（复用 resolve() 越界校验），不入库正文。
-- 注册表动态化：CapabilityIconRegistry 改由本表读取（替换硬编码白名单）；品牌键 skillhub/modelscope 沿用
-- （无资产时展示端回退类型默认）；自定义/同步图标键＝icon-{short_id}；icon_key 命名约束 ^[a-z0-9-]{1,64}$，禁远程 URL。
-- 能力级 icon_key 为展示字段（PUT info 可改，须命中注册表）；展示解析优先能力级、回退版本 capability_json.icon_key。

CREATE TABLE business_capability_icon (
  icon_key VARCHAR(64) PRIMARY KEY,
  asset_relpath VARCHAR(255) NOT NULL,
  content_type VARCHAR(32) NOT NULL,
  byte_size INT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  origin VARCHAR(16) NOT NULL CHECK (origin IN ('upload','sync')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

ALTER TABLE business_capability ADD COLUMN icon_key VARCHAR(64) NULL AFTER requires_credential;