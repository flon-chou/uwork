-- V38 能力名称与描述覆盖（2026-12-28 能力名称/展示名称语义整正；软件设计 §2.7.1、capability §3.3.1）：
-- business_capability 新增声明名 name（非空，回填后置 NOT NULL）与运营覆盖描述 summary_override（可空，NULL＝无覆盖）；
-- 既有 summary 列语义转为派生值（随制品/来源自动刷新），对外有效描述＝COALESCE(summary_override, summary)。
-- 非破坏性：只增列与回填，不改写既有展示名 display_name。
ALTER TABLE business_capability ADD COLUMN name VARCHAR(128) NULL AFTER publisher;
ALTER TABLE business_capability ADD COLUMN summary_override TEXT NULL;

UPDATE business_capability SET name = CASE
  WHEN source_external_id IS NOT NULL AND source_external_id <> ''
    THEN LEFT(SUBSTRING_INDEX(source_external_id, '/', -1), 128)
  ELSE display_name END;

UPDATE business_capability SET name = display_name WHERE name IS NULL OR name = '';

ALTER TABLE business_capability MODIFY COLUMN name VARCHAR(128) NOT NULL;
