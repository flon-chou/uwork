-- V19 平台模型 ID 规则落地（ADR-028；软件设计 §2.7.1.1、§6.5.4、§6.9）：
--   1) 存量平台模型 ID 一次性回填为「所在渠道供应商标识 + "/" + 原平台模型 ID」，不留别名；
--      只改当前配置（渠道目录、覆盖层、用户价格、供应商成本价、分时价），历史记录不动；
--   2) 渠道与供应商一对一：provider 加唯一键 uq_model_channel_provider。
-- 全部校验先于任何写入：任一条件不满足即中止并列出明细，不猜测处理、不自动删数据。
--
-- 排序规则：JSON_TABLE 展开出的字符串固定为 utf8mb4_0900_ai_ci，而表列随库默认（dev 库为
-- utf8mb4_unicode_ci），两者直接比较或拼接报 1267 Illegal mix of collations；故目录条目的字符串
-- 与表列同处一个表达式时一律显式 COLLATE utf8mb4_bin——按字节精确匹配，与服务的字符串相等语义一致。
DROP PROCEDURE IF EXISTS uwork_v19_backfill_model_id;
DELIMITER //
CREATE PROCEDURE uwork_v19_backfill_model_id()
BEGIN
  DECLARE v_count INT DEFAULT 0;
  DECLARE v_samples TEXT;
  DECLARE v_msg TEXT;

  -- 渠道目录逐条展开（保持目录内顺序；entry 为该条目原始 JSON 对象，回填时只改 model_id）
  DROP TEMPORARY TABLE IF EXISTS v19_entries;
  CREATE TEMPORARY TABLE v19_entries AS
  SELECT c.id channel_id,
         c.provider,
         e.ord,
         e.model_id old_id,
         e.upstream_model_id,
         CONCAT(c.provider, '/', e.model_id COLLATE utf8mb4_bin) new_id,
         JSON_EXTRACT(c.model_catalog, CONCAT('$[', e.ord - 1, ']')) entry
  FROM business_model_channel c
  JOIN JSON_TABLE(c.model_catalog, '$[*]' COLUMNS (
         ord FOR ORDINALITY,
         model_id TEXT PATH '$.model_id',
         upstream_model_id TEXT PATH '$.upstream_model_id'
       )) e;

  -- ① 渠道供应商重复：加唯一键前先查重，有重复就让迁移失败
  SELECT COUNT(*), LEFT(GROUP_CONCAT(provider ORDER BY provider SEPARATOR ', '), 48)
    INTO v_count, v_samples
  FROM (SELECT provider FROM business_model_channel GROUP BY provider HAVING COUNT(*) > 1) d;
  IF v_count > 0 THEN
    SET v_msg = LEFT(CONCAT('V19 中止：供应商标识已有多个渠道（加唯一键前须人工处理）',
                            v_count, ' 个：', v_samples), 128);
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;

  -- ② 渠道目录条目缺 model_id 或 upstream_model_id
  SELECT COUNT(*), LEFT(GROUP_CONCAT(CONCAT(channel_id, '#', ord) ORDER BY channel_id, ord SEPARATOR ', '), 40)
    INTO v_count, v_samples
  FROM v19_entries
  WHERE old_id IS NULL OR upstream_model_id IS NULL OR old_id = '' OR upstream_model_id = '';
  IF v_count > 0 THEN
    SET v_msg = LEFT(CONCAT('V19 中止：渠道目录条目缺 model_id 或 upstream_model_id ',
                            v_count, ' 条：', v_samples), 128);
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;

  -- ③ 原平台模型 ID 与 upstream_model_id 不一致（旧「关联已有平台模型」形态）：前缀归属无法确定
  SELECT COUNT(*),
         LEFT(GROUP_CONCAT(CONCAT(channel_id, '#', old_id COLLATE utf8mb4_bin)
                           ORDER BY channel_id, old_id SEPARATOR ', '), 40)
    INTO v_count, v_samples
  FROM v19_entries
  WHERE old_id COLLATE utf8mb4_bin <> upstream_model_id COLLATE utf8mb4_bin;
  IF v_count > 0 THEN
    SET v_msg = LEFT(CONCAT('V19 中止：原平台模型 ID 与 upstream_model_id 不一致 ',
                            v_count, ' 条：', v_samples), 128);
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;

  -- ④ 同一 model_id 出现在多个渠道目录（含单渠道内重复）：覆盖层与价格行无法归属到唯一前缀
  SELECT COUNT(*), LEFT(GROUP_CONCAT(model_id ORDER BY model_id SEPARATOR ', '), 48)
    INTO v_count, v_samples
  FROM (SELECT old_id model_id FROM v19_entries
        GROUP BY old_id HAVING COUNT(*) > 1 OR COUNT(DISTINCT channel_id) > 1) d;
  IF v_count > 0 THEN
    SET v_msg = LEFT(CONCAT('V19 中止：同一平台模型 ID 出现在多个渠道目录 ',
                            v_count, ' 个：', v_samples), 128);
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;

  -- ⑤ 加前缀后超过列宽 96：不截断
  SELECT COUNT(*),
         LEFT(GROUP_CONCAT(CONCAT(provider, '/', old_id COLLATE utf8mb4_bin)
                           ORDER BY new_id SEPARATOR ', '), 48)
    INTO v_count, v_samples
  FROM v19_entries
  WHERE CHAR_LENGTH(new_id) > 96;
  IF v_count > 0 THEN
    SET v_msg = LEFT(CONCAT('V19 中止：加供应商标识前缀后超过 96 字符 ',
                            v_count, ' 条：', v_samples), 128);
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;

  -- ⑥ 加前缀后冲突：不同渠道目录条目得到同一平台模型 ID
  SELECT COUNT(*), LEFT(GROUP_CONCAT(model_id ORDER BY model_id SEPARATOR ', '), 48)
    INTO v_count, v_samples
  FROM (SELECT new_id model_id FROM v19_entries GROUP BY new_id HAVING COUNT(*) > 1) d;
  IF v_count > 0 THEN
    SET v_msg = LEFT(CONCAT('V19 中止：加供应商标识前缀后平台模型 ID 冲突 ',
                            v_count, ' 个：', v_samples), 128);
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;

  -- ⑦ 孤儿：当前配置表里有渠道目录都不包含的 model_id，无渠道可取供应商标识
  SELECT COUNT(*), LEFT(GROUP_CONCAT(CONCAT(src, ':', model_id) ORDER BY src, model_id SEPARATOR ', '), 40)
    INTO v_count, v_samples
  FROM (
    SELECT 'business_model_overlay' src, model_id FROM business_model_overlay
    UNION ALL SELECT 'business_model_price', model_id FROM business_model_price
    UNION ALL SELECT 'business_provider_price', model_id FROM business_provider_price
    UNION ALL SELECT 'business_model_time_band', model_id FROM business_model_time_band
  ) c
  WHERE NOT EXISTS (SELECT 1 FROM v19_entries k WHERE k.old_id COLLATE utf8mb4_bin = c.model_id);
  IF v_count > 0 THEN
    SET v_msg = LEFT(CONCAT('V19 中止：当前配置表存在渠道目录之外的模型 ID ',
                            v_count, ' 行：', v_samples), 128);
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;

  -- ===== 校验全部通过，以下才写入（大小写折叠类冲突已由 ①④ 在列排序规则下拦下；
  --       若仍有约束拒绝，UPDATE 以原始错误中止，迁移整体失败）=====

  -- 渠道目录：逐条只改 model_id，其余字段与目录内顺序保持不变；空目录的渠道无行可联、原样保留
  UPDATE business_model_channel c
  JOIN (
    SELECT channel_id,
           ROW_NUMBER() OVER w rn,
           JSON_ARRAYAGG(JSON_SET(entry, '$.model_id', new_id)) OVER w catalog
    FROM v19_entries
    WINDOW w AS (PARTITION BY channel_id ORDER BY ord
                 ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
  ) rebuilt ON rebuilt.channel_id = c.id AND rebuilt.rn = 1
  SET c.model_catalog = rebuilt.catalog;

  -- ④ 已保证每个原 ID 只对应一个新 ID，映射是函数；不存在的原 ID 无行可联、原样保留
  UPDATE business_model_overlay t
  JOIN (SELECT DISTINCT old_id, new_id FROM v19_entries) m
    ON t.model_id = m.old_id COLLATE utf8mb4_bin
  SET t.model_id = m.new_id;

  UPDATE business_model_price t
  JOIN (SELECT DISTINCT old_id, new_id FROM v19_entries) m
    ON t.model_id = m.old_id COLLATE utf8mb4_bin
  SET t.model_id = m.new_id;

  UPDATE business_provider_price t
  JOIN (SELECT DISTINCT old_id, new_id FROM v19_entries) m
    ON t.model_id = m.old_id COLLATE utf8mb4_bin
  SET t.model_id = m.new_id;

  UPDATE business_model_time_band t
  JOIN (SELECT DISTINCT old_id, new_id FROM v19_entries) m
    ON t.model_id = m.old_id COLLATE utf8mb4_bin
  SET t.model_id = m.new_id;

  DROP TEMPORARY TABLE IF EXISTS v19_entries;
END//
DELIMITER ;
CALL uwork_v19_backfill_model_id();
DROP PROCEDURE uwork_v19_backfill_model_id;

-- 渠道与供应商一对一（软件设计 §2.7.1.1）：存储过程内已确认无重复供应商标识
ALTER TABLE business_model_channel
  ADD UNIQUE KEY uq_model_channel_provider (provider);
