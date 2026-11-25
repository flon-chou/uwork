-- 补齐套餐快照内部 code 与唯一在售体验套餐约束。
ALTER TABLE business_plan_snapshot
    ADD COLUMN code VARCHAR(64) NULL AFTER plan_id;

UPDATE business_plan_snapshot s
JOIN business_plan p ON p.id = s.plan_id
SET s.code = p.code;

ALTER TABLE business_plan_snapshot
    MODIFY COLUMN code VARCHAR(64) NOT NULL;

ALTER TABLE business_plan
    ADD COLUMN active_trial TINYINT GENERATED ALWAYS AS
        (IF(audience = 'trial' AND status = 'active', 1, NULL)) STORED AFTER config_version,
    ADD UNIQUE KEY uq_plan_active_trial (active_trial);
