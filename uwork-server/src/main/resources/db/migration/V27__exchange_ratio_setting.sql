-- 平台积分兑换比例（US-PLT-20，2026-12-22 用户裁定登记）：
-- 版本化行、最新行即当前生效比例、立即生效；不建种子行（未设置态由无行表达，发布平台价与非体验套餐前须先维护）。
-- business_plan.credits_source：存量行按 manual 回填（既有积分视为运营手工值，不被比例重估静默改写）；
-- 本迁移只新增表与列，不改写既有数据，不触碰历史账务与价格快照。
CREATE TABLE system_exchange_ratio (
  version INT PRIMARY KEY,                      -- 版本化行：version 递增，最新行即当前生效比例
  ratio DECIMAL(18,8) NOT NULL,                 -- 积分/元；必填正数，不设缺省值；发布平台价时冻结进价格版本
  updated_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK (ratio > 0)
) ENGINE=InnoDB;

ALTER TABLE business_plan
  ADD COLUMN credits_source VARCHAR(16) NOT NULL DEFAULT 'manual'
    CHECK (credits_source IN ('derived','manual')) AFTER credits_included;
