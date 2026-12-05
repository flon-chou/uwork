-- V17 图标资产改 DB base64 存储（软件设计 §2.7.1／§3.17，2026-12-05 裁定登记）。
-- 图标彻底脱离制品目录：根除目录漂移致图标全量 404 一类故障；浏览直显上游 icon_url 零下载。
-- 资产本体以 base64 入 content_base64（MEDIUMTEXT，规范化后 ≤512KB → base64 ≤~683KB）；
-- asset_relpath 删除（无文件补偿、无双读）；存量行由一次性运维脚本按文件名（＝icon_key）回填，
-- 空内容按缺失处理（读取面 404）。

ALTER TABLE business_capability_icon
  ADD COLUMN content_base64 MEDIUMTEXT NULL AFTER icon_key,
  DROP COLUMN asset_relpath;