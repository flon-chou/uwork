-- V33 价格版本新增计价形态 billing_profile 与 not_applicable 维度状态（2026-12 模型描述/计价形态/重排纠正版；data-model §2.7.1）：
-- ① business_provider_price_version 新增可空 billing_profile（历史版本保留 NULL，不得用于新调用）；
-- ② 四个维度状态 CHECK 约束允许 not_applicable（与 priced/missing/declared_free 语义分离）；
-- ③ business_model_price_version 新增可空 billing_profile（新发布版本必须非空）；
-- 只增列与调整 CHECK 约束，不改写历史价格、账务、调用记录或已封账快照。
ALTER TABLE business_provider_price_version
  ADD COLUMN billing_profile VARCHAR(32) NULL AFTER price_unit;
ALTER TABLE business_provider_price_version
  DROP CHECK business_provider_price_version_chk_1,
  DROP CHECK business_provider_price_version_chk_2,
  DROP CHECK business_provider_price_version_chk_3,
  DROP CHECK business_provider_price_version_chk_4;
ALTER TABLE business_provider_price_version
  ADD CONSTRAINT business_provider_price_version_chk_1
    CHECK (input_uncached_state IN ('priced','missing','declared_free','not_applicable')),
  ADD CONSTRAINT business_provider_price_version_chk_2
    CHECK (cache_read_state IN ('priced','missing','declared_free','not_applicable')),
  ADD CONSTRAINT business_provider_price_version_chk_3
    CHECK (cache_write_state IN ('priced','missing','declared_free','not_applicable')),
  ADD CONSTRAINT business_provider_price_version_chk_4
    CHECK (output_state IN ('priced','missing','declared_free','not_applicable'));
ALTER TABLE business_model_price_version
  ADD COLUMN billing_profile VARCHAR(32) NULL AFTER rate_version;
