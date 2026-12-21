-- 阶段 5 价格三层：新建独立命名的新价格表结构（供应商原价 → 模型系数 → 平台价）。
-- 旧表 business_provider_price / business_model_price 保持原名、原结构、原数据不动（留待第 4 批守卫退役）；
-- 迁移只新增表，不改写或删除任何既有数据，不触碰历史账务与调用记录。
-- 存量价格清空与旧表/死表退役由第 4 批以守卫迁移执行；本迁移不涉 business_model_time_band /
-- business_discount_rule / business_exchange_rate。
CREATE TABLE business_provider_price_version (        -- 供应商原价版本（模型级；不记录来源；生效区间随同版本 business_model_price）
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  rate_version INT NOT NULL,
  currency CHAR(3) NOT NULL,                  -- 原价真实币种（不写死 CNY，不做无凭据换算）
  price_unit VARCHAR(32) NOT NULL,            -- 原价真实单位（按上游原样入库）
  input_uncached_state VARCHAR(16) NOT NULL CHECK (input_uncached_state IN ('priced','missing','declared_free')),
  input_uncached_price DECIMAL(20,8),         -- priced 时非空且可为 0（0 只表示真免费）；missing/declared_free 为 NULL
  cache_read_state VARCHAR(16) NOT NULL CHECK (cache_read_state IN ('priced','missing','declared_free')),
  cache_read_price DECIMAL(20,8),
  cache_write_state VARCHAR(16) NOT NULL CHECK (cache_write_state IN ('priced','missing','declared_free')),
  cache_write_price DECIMAL(20,8),
  output_state VARCHAR(16) NOT NULL CHECK (output_state IN ('priced','missing','declared_free')),
  output_price DECIMAL(20,8),
  thinking_output_price DECIMAL(20,8),        -- 思考模式输出价（可选；NULL＝无模式差价，按普通输出价计）
  CHECK ((input_uncached_state='priced') = (input_uncached_price IS NOT NULL)),
  CHECK ((cache_read_state='priced') = (cache_read_price IS NOT NULL)),
  CHECK ((cache_write_state='priced') = (cache_write_price IS NOT NULL)),
  CHECK ((output_state='priced') = (output_price IS NOT NULL)),
  UNIQUE KEY uq_provider_price (model_id, rate_version)
) ENGINE=InnoDB;
-- 维度三态：priced=有价（含明确 0＝真免费）；missing=未提供/待补齐（告警，模型不可用）；declared_free=运营显式声明不收费（带版本，按 0 计）。

CREATE TABLE business_provider_price_tier (   -- 阶梯原价：按单次请求输入长度分档
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  rate_version INT NOT NULL,
  up_to_input_tokens BIGINT NOT NULL,
  input_uncached_price DECIMAL(20,8) NOT NULL,
  cache_read_price DECIMAL(20,8) NOT NULL,
  cache_write_price DECIMAL(20,8) NOT NULL,
  output_price DECIMAL(20,8) NOT NULL,
  UNIQUE KEY uq_provider_price_tier (model_id, rate_version, up_to_input_tokens)
) ENGINE=InnoDB;

CREATE TABLE business_provider_price_time_band (  -- 忙闲时段原价：时段 + 星期 + 法定节假日按空闲
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  rate_version INT NOT NULL,
  band_name VARCHAR(32) NOT NULL,
  band_start TIME NOT NULL,                   -- 时段起（支持跨零点：band_start > band_end）
  band_end TIME NOT NULL,
  weekdays JSON NOT NULL,                     -- 星期范围 [1..7]，空数组=每天
  holiday_as_idle TINYINT(1) NOT NULL DEFAULT 1, -- 法定节假日按空闲（固定规则）
  input_uncached_price DECIMAL(20,8) NOT NULL,
  cache_read_price DECIMAL(20,8) NOT NULL,
  cache_write_price DECIMAL(20,8) NOT NULL,
  output_price DECIMAL(20,8) NOT NULL,
  INDEX ix_provider_time_band_model (model_id, rate_version)
) ENGINE=InnoDB;

CREATE TABLE business_model_price_version (           -- 平台价版本（模型级；系数与兑换比例随版本固化，版本可回放）
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  rate_version INT NOT NULL,
  coefficient DECIMAL(12,6) NOT NULL,          -- 模型级系数：必填、无缺省值、无全局默认；改系数生成新版本
  exchange_ratio DECIMAL(18,8) NOT NULL,       -- 元→积分兑换比例：显式输入占位，与套餐定价一起重做
  input_uncached_credits_per_ktok DECIMAL(12,6), -- 平台价 = 原价 ÷ 1000 × 兑换比例 × 系数；原价维度 missing 时为 NULL
  cache_read_credits_per_ktok DECIMAL(12,6),
  cache_write_credits_per_ktok DECIMAL(12,6),
  output_credits_per_ktok DECIMAL(12,6),
  thinking_output_credits_per_ktok DECIMAL(12,6), -- 思考模式输出价（可选）
  min_charge_credits DECIMAL(12,4) NOT NULL DEFAULT 0,
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6),
  UNIQUE KEY uq_model_price (model_id, rate_version)
) ENGINE=InnoDB;
