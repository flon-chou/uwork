-- V14 技能草稿工作区（软件设计 §2.7.1 目标镜像、§3.17 draft 端点登记，2026-12-02 登记）。
-- 草稿文件本体落 ArtifactStore baseDir 下 drafts/{capability_id}/ 相对键（复用 resolve() 越界校验），
-- 不入库正文；本表只登记草稿存在性、基线版本与最近操作人（updated_by=账号 ID）。
-- clear＝删本行＋清 drafts/{capability_id}/ 目录；publish 成功后同样清理。

CREATE TABLE business_capability_draft (
  capability_id VARCHAR(12) PRIMARY KEY,
  base_version VARCHAR(32) NULL,
  updated_by VARCHAR(12) NOT NULL,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;